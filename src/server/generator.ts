import { FAILURE_CODES } from "../core/codes.ts";
import type { ValidationIssue } from "../core/issues.ts";
import {
  MAX_OUTPUT_TOKENS,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
  computeMaxTokens,
  summarizePromptCuts,
} from "../core/prompt-base.ts";
import { extractJsonObject, isCapacityFinishReason, isProviderDeclineFinishReason } from "../core/result.ts";
import { boundRawOutputText } from "../core/text.ts";
import type { TurnModelInfo, TurnRawOutput } from "../core/turn.ts";
import type {
  CapabilityLanguageModelCompletion,
  CapabilityLanguageModelCompletionOptions,
  CapabilityLanguageModelMessage,
  CapabilityResolvedLanguageModel,
} from "./host-types.ts";

export { MAX_OUTPUT_TOKENS, PLAN_MAX_OUTPUT_TOKENS, computeMaxTokens } from "../core/prompt-base.ts";

// Conservative prompt budget used when a model does not report a context limit.
// The number comes from one constant in prompt-base.ts.
export const UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS = UNKNOWN_PROMPT_TOKEN_BUDGET;

// Total token budget (prompt plus output) used when a model does not report a context limit.
export const UNKNOWN_CONTEXT_TOTAL_BUDGET_TOKENS = UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS + MAX_OUTPUT_TOKENS;

export const CAPACITY_ERROR_MESSAGE =
  "The prompt or response does not fit the context and output limits for this connection. Try a connection with a larger context window.";
export const CANCELLED_ERROR_MESSAGE = "The request was cancelled.";
export const FORMAT_ERROR_MESSAGE =
  "The model response did not match the required JSON shape after one repair attempt.";
export const REPAIR_FIT_ERROR_MESSAGE =
  "The model response did not match the required JSON shape, and the repair prompt did not fit the context limits, so no repair was sent.";
export const PROVIDER_ERROR_MESSAGE = "The language model provider did not complete the request.";
export const PROVIDER_DECLINED_ERROR_MESSAGE = "The language model provider declined the request.";
export const SEMANTIC_INVALID_ERROR_MESSAGE = "The model response was not usable after semantic validation.";

export const STATE_OVER_BUDGET_ERROR_MESSAGE =
  "The campaign state is too large or full to record this turn. Close or remove older records and try again.";

export type GenerationErrorCode =
  | typeof FAILURE_CODES.cancelled
  | typeof FAILURE_CODES.capacity
  | typeof FAILURE_CODES.promptCapacity
  | typeof FAILURE_CODES.formatInvalid
  | typeof FAILURE_CODES.providerError
  | typeof FAILURE_CODES.providerDeclined
  | typeof FAILURE_CODES.semanticInvalid
  | typeof FAILURE_CODES.stateOverBudget;

export interface GenerationMetrics {
  latencyMs: number;
  finishReason: string | null;
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  modelName: string;
  providerImplementation: string;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  // Largest request measured in JavaScript UTF-16 units across all attempts.
  promptCharacters: number;
  // Prompt token budget used to fit the request, and the cut codes applied to
  // the first fitted request. TurnModelInfo stores the summarized form.
  promptTokenBudget: number | null;
  promptCuts: string[];
  // Bounded raw response text per attempt when the caller requests capture.
  rawOutputs: TurnRawOutput[];
  // True when a failed structured call got only empty or whitespace replies.
  noUsableText: boolean;
}

function usageNumber(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(Math.min(value, 1_000_000_000));
}

// Converts one generation metrics snapshot into the stored TurnModelInfo shape.
// Raw output is included only when the caller requested capture for this call.
export function modelInfoFromMetrics(metrics: GenerationMetrics, includeRawOutput: boolean): TurnModelInfo {
  const modelName = (metrics.modelName || "unknown").slice(0, 200);
  const providerImplementation = (metrics.providerImplementation || "unknown").slice(0, 200);
  return {
    modelName,
    providerImplementation,
    usage: {
      promptTokens: usageNumber(metrics.promptTokens),
      outputTokens: usageNumber(metrics.outputTokens),
      reasoningTokens: usageNumber(metrics.reasoningTokens),
    },
    latencyMs:
      typeof metrics.latencyMs === "number" && Number.isFinite(metrics.latencyMs) && metrics.latencyMs >= 0
        ? metrics.latencyMs
        : 0,
    finishReason: typeof metrics.finishReason === "string" ? metrics.finishReason.slice(0, 60) : null,
    repairAttempted: metrics.repairAttempted,
    repairSucceeded: metrics.repairSucceeded,
    promptCharacters:
      typeof metrics.promptCharacters === "number" &&
      Number.isFinite(metrics.promptCharacters) &&
      metrics.promptCharacters >= 0
        ? Math.floor(metrics.promptCharacters)
        : 0,
    promptTokenBudget:
      typeof metrics.promptTokenBudget === "number" &&
      Number.isFinite(metrics.promptTokenBudget) &&
      metrics.promptTokenBudget >= 0
        ? Math.floor(metrics.promptTokenBudget)
        : null,
    promptCuts: summarizePromptCuts(Array.isArray(metrics.promptCuts) ? metrics.promptCuts : []),
    rawOutputs: includeRawOutput ? metrics.rawOutputs.map((entry) => ({ ...entry })) : [],
  };
}

export class GenerationError extends Error {
  readonly code: GenerationErrorCode;
  readonly metrics?: GenerationMetrics;
  // Where the failure happened: "fit" is the pre-call host fitContext gate,
  // "call" is the model call or its finish-reason handling. Single-attempt
  // callers use the stage to tell a deterministic pre-call prompt refusal
  // apart from a provider-side capacity outcome. generateWithRepair leaves it
  // unset, so its behavior is unchanged.
  readonly stage?: "fit" | "call";

  constructor(
    code: GenerationErrorCode,
    message: string,
    metrics?: GenerationMetrics,
    stage?: "fit" | "call",
  ) {
    super(message);
    this.name = "GenerationError";
    this.code = code;
    this.metrics = metrics;
    this.stage = stage;
  }
}

function promptCharactersOf(messages: readonly CapabilityLanguageModelMessage[]): number {
  let total = 0;
  for (const message of messages) {
    if (typeof message.content === "string") total += message.content.length;
  }
  return total;
}

function createInitialMetrics(
  model: CapabilityResolvedLanguageModel,
  promptTokenBudget?: number | null,
  promptCuts?: readonly string[],
): GenerationMetrics {
  return {
    latencyMs: 0,
    finishReason: null,
    promptTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    modelName: model.model,
    providerImplementation: model.name,
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget:
      typeof promptTokenBudget === "number" && Number.isFinite(promptTokenBudget) && promptTokenBudget >= 0
        ? Math.floor(promptTokenBudget)
        : null,
    promptCuts: Array.isArray(promptCuts) ? promptCuts.filter((code) => typeof code === "string") : [],
    rawOutputs: [],
    noUsableText: false,
  };
}

function recordRawOutput(
  target: TurnRawOutput[],
  attempt: TurnRawOutput["attempt"],
  content: string | null,
): void {
  const bounded = boundRawOutputText(typeof content === "string" ? content : "");
  target.push({ attempt, text: bounded.text, truncated: bounded.truncated });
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
  // Optional per-call output cap before the model's own maxOutputTokens clamp.
  outputTokenCap?: number;
  now?: () => number;
  buildFirstMessages: () => CapabilityLanguageModelMessage[];
  buildRepairMessages: (input: {
    previousOutput: string;
    formatErrors: ValidationIssue[];
  }) => CapabilityLanguageModelMessage[];
  evaluate: (raw: unknown) => GeneratorEvaluation<T>;
  // Capture bounded raw response text in metrics. Durable Turn storage
  // requests this only when the campaign setting is on.
  captureRawOutput?: boolean;
  // Prompt fit metadata for the first request: the token budget and the cut
  // codes returned by the fitter.
  promptTokenBudget?: number | null;
  promptCuts?: readonly string[];
}

export interface GeneratorOutcome<T> {
  result: T;
  metrics: GenerationMetrics;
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

function formatErrorsFromExtraction(extraction: { code: string; detail?: string }): ValidationIssue[] {
  const message =
    extraction.detail !== undefined && extraction.detail.length > 0
      ? `JSON syntax error: ${extraction.detail}`
      : extraction.code === "empty"
        ? "The response is empty."
        : "The response is not a JSON object.";
  return [{ path: "", code: `json.${extraction.code}`, message }];
}

// Shared model generation: one fit/capacity check, one model call, optional one
// repair for structural or response-level failures, and one stable metrics snapshot.
export async function generateWithRepair<T>(request: GeneratorRequest<T>): Promise<GeneratorOutcome<T>> {
  const { model, signal } = request;
  const now = request.now ?? (() => Date.now());
  const startedAt = now();
  const metrics = createInitialMetrics(model, request.promptTokenBudget, request.promptCuts);
  const captureRawOutput = request.captureRawOutput === true;
  const requestedMaxTokens = computeMaxTokens(model.maxOutputTokens, request.outputTokenCap);
  const unknownContextTotalBudgetTokens =
    UNKNOWN_CONTEXT_TOTAL_BUDGET_TOKENS + Math.max(0, requestedMaxTokens - MAX_OUTPUT_TOKENS);

  let promptTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;
  let receivedCompletion = false;
  let receivedText = false;

  const snapshot = (): GenerationMetrics => {
    metrics.latencyMs = Math.max(0, now() - startedAt);
    metrics.promptTokens = promptTokens;
    metrics.outputTokens = outputTokens;
    metrics.reasoningTokens = reasoningTokens;
    return metrics;
  };

  const fail = (code: GenerationErrorCode, message: string): never => {
    metrics.noUsableText =
      (code === FAILURE_CODES.formatInvalid || code === FAILURE_CODES.capacity) &&
      receivedCompletion &&
      !receivedText;
    throw new GenerationError(code, message, snapshot());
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
    }
  };

  const recordPromptCharacters = (messages: readonly CapabilityLanguageModelMessage[]) => {
    const characters = promptCharactersOf(messages);
    if (characters > metrics.promptCharacters) metrics.promptCharacters = characters;
  };

  const prepare = (
    messages: CapabilityLanguageModelMessage[],
  ): { messages: CapabilityLanguageModelMessage[]; maxTokens: number } => {
    recordPromptCharacters(messages);
    const fit = model.fitContext(messages, { maxTokens: requestedMaxTokens });
    const changed = !sameMessages(fit.messages, messages);
    const reducedOutput =
      typeof fit.maxTokens === "number" &&
      Number.isFinite(fit.maxTokens) &&
      fit.maxTokens < requestedMaxTokens;
    const overUnknownBudget =
      model.maxContext === null &&
      fit.estimatedTokensBefore + requestedMaxTokens > unknownContextTotalBudgetTokens;
    if (fit.trimmed || changed || reducedOutput || overUnknownBudget) {
      fail(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
    }
    return { messages: fit.messages, maxTokens: fit.maxTokens ?? requestedMaxTokens };
  };

  const callModel = async (
    messages: CapabilityLanguageModelMessage[],
    maxTokens: number,
    attempt: TurnRawOutput["attempt"],
  ): Promise<CapabilityLanguageModelCompletion> => {
    if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE);
    if (attempt === "repair") metrics.repairAttempted = true;
    let completion: CapabilityLanguageModelCompletion;
    try {
      const completionOptions: CapabilityLanguageModelCompletionOptions = { maxTokens, signal };
      completion = await model.chatComplete(messages, completionOptions);
    } catch {
      if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE);
      fail(FAILURE_CODES.providerError, PROVIDER_ERROR_MESSAGE);
      throw new Error("unreachable");
    }
    receivedCompletion = true;
    if (typeof completion.content === "string" && completion.content.trim().length > 0) {
      receivedText = true;
    }
    if (captureRawOutput) {
      recordRawOutput(metrics.rawOutputs, attempt, completion.content ?? null);
    }
    if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE);
    metrics.finishReason = typeof completion.finishReason === "string" ? completion.finishReason : null;
    recordUsage(completion);
    if (isCapacityFinishReason(completion.finishReason)) {
      fail(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
    }
    if (isProviderDeclineFinishReason(completion.finishReason)) {
      fail(FAILURE_CODES.providerDeclined, PROVIDER_DECLINED_ERROR_MESSAGE);
    }
    if (completion.finishReason === "abort") fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE);
    if (completion.finishReason === "error") fail(FAILURE_CODES.providerError, PROVIDER_ERROR_MESSAGE);
    snapshot();
    return completion;
  };

  const firstMessages = request.buildFirstMessages();
  const firstPrepared = prepare(firstMessages);
  const firstCompletion = await callModel(firstPrepared.messages, firstPrepared.maxTokens, "first");
  const firstExtraction = extractJsonObject(firstCompletion.content);

  let firstRepairIssues: ValidationIssue[];
  if (firstExtraction.ok) {
    const evaluation = request.evaluate(firstExtraction.value);
    if (evaluation.ok) {
      return { result: evaluation.value, metrics: snapshot() };
    }
    if (evaluation.failure === "state_capacity") {
      // The stored state cannot take this response. A repair call would not change that.
      return fail(FAILURE_CODES.stateOverBudget, STATE_OVER_BUDGET_ERROR_MESSAGE);
    }
    firstRepairIssues = evaluation.repairIssues;
  } else {
    firstRepairIssues = formatErrorsFromExtraction(firstExtraction);
  }

  let repairPrepared: { messages: CapabilityLanguageModelMessage[]; maxTokens: number };
  try {
    const repairMessages = request.buildRepairMessages({
      previousOutput: firstCompletion.content ?? "",
      formatErrors: firstRepairIssues,
    });
    repairPrepared = prepare(repairMessages);
  } catch (error) {
    if (signal.aborted) return fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE);
    if (
      error instanceof GenerationError &&
      (error.code === FAILURE_CODES.capacity || error.code === FAILURE_CODES.promptCapacity)
    ) {
      // Local repair construction or fit failed before dispatch. Keep the first
      // attempt metrics and say no repair was sent, not larger-context advice.
      return fail(FAILURE_CODES.formatInvalid, REPAIR_FIT_ERROR_MESSAGE);
    }
    if (error instanceof GenerationError && error.metrics === undefined) {
      throw new GenerationError(error.code, error.message, snapshot());
    }
    throw error;
  }
  const repairCompletion = await callModel(repairPrepared.messages, repairPrepared.maxTokens, "repair");
  const repairExtraction = extractJsonObject(repairCompletion.content);
  if (!repairExtraction.ok) {
    metrics.repairSucceeded = false;
    return fail(FAILURE_CODES.formatInvalid, FORMAT_ERROR_MESSAGE);
  }
  const repairEvaluation = request.evaluate(repairExtraction.value);
  if (!repairEvaluation.ok) {
    metrics.repairSucceeded = false;
    if (repairEvaluation.failure === "format") {
      return fail(FAILURE_CODES.formatInvalid, FORMAT_ERROR_MESSAGE);
    }
    if (repairEvaluation.failure === "state_capacity") {
      return fail(FAILURE_CODES.stateOverBudget, STATE_OVER_BUDGET_ERROR_MESSAGE);
    }
    return fail(FAILURE_CODES.semanticInvalid, SEMANTIC_INVALID_ERROR_MESSAGE);
  }
  metrics.repairSucceeded = true;
  return { result: repairEvaluation.value, metrics: snapshot() };
}

export interface TextGenerationRequest {
  model: CapabilityResolvedLanguageModel;
  signal: AbortSignal;
  now?: () => number;
  // Optional per-call output cap before the model's own maxOutputTokens clamp.
  outputTokenCap?: number;
  buildMessages: () => CapabilityLanguageModelMessage[];
  captureRawOutput?: boolean;
  promptTokenBudget?: number | null;
  promptCuts?: readonly string[];
}

export interface TextGenerationOutcome {
  content: string;
  metrics: GenerationMetrics;
}

// Shared prose generation: one fit/capacity check, one model call, and one
// stable metrics snapshot. Narrator prose is free text, so there is no JSON
// extraction or repair.
export async function generateText(request: TextGenerationRequest): Promise<TextGenerationOutcome> {
  const { model, signal } = request;
  const now = request.now ?? (() => Date.now());
  const startedAt = now();
  const metrics = createInitialMetrics(model, request.promptTokenBudget, request.promptCuts);
  const captureRawOutput = request.captureRawOutput === true;
  const requestedMaxTokens = computeMaxTokens(model.maxOutputTokens, request.outputTokenCap);
  let promptTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;

  const snapshot = (): GenerationMetrics => {
    metrics.latencyMs = Math.max(0, now() - startedAt);
    metrics.promptTokens = promptTokens;
    metrics.outputTokens = outputTokens;
    metrics.reasoningTokens = reasoningTokens;
    return metrics;
  };
  const fail = (code: GenerationErrorCode, message: string, stage?: "fit" | "call"): never => {
    throw new GenerationError(code, message, snapshot(), stage);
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
    }
  };

  const messages = request.buildMessages();
  metrics.promptCharacters = promptCharactersOf(messages);
  const fit = model.fitContext(messages, { maxTokens: requestedMaxTokens });
  const changed = !sameMessages(fit.messages, messages);
  const reducedOutput =
    typeof fit.maxTokens === "number" && Number.isFinite(fit.maxTokens) && fit.maxTokens < requestedMaxTokens;
  const overUnknownBudget =
    model.maxContext === null &&
    fit.estimatedTokensBefore + requestedMaxTokens > UNKNOWN_CONTEXT_TOTAL_BUDGET_TOKENS;
  if (fit.trimmed || changed || reducedOutput || overUnknownBudget) {
    fail(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE, "fit");
  }
  const maxTokens = fit.maxTokens ?? requestedMaxTokens;
  if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE, "call");
  let completion: CapabilityLanguageModelCompletion;
  try {
    const completionOptions: CapabilityLanguageModelCompletionOptions = { maxTokens, signal };
    completion = await model.chatComplete(fit.messages, completionOptions);
  } catch {
    if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE, "call");
    fail(FAILURE_CODES.providerError, PROVIDER_ERROR_MESSAGE, "call");
    throw new Error("unreachable");
  }
  if (captureRawOutput) {
    recordRawOutput(metrics.rawOutputs, "first", completion.content ?? null);
  }
  if (signal.aborted) fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE, "call");
  metrics.finishReason = typeof completion.finishReason === "string" ? completion.finishReason : null;
  recordUsage(completion);
  if (isCapacityFinishReason(completion.finishReason)) {
    fail(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE, "call");
  }
  if (isProviderDeclineFinishReason(completion.finishReason)) {
    fail(FAILURE_CODES.providerDeclined, PROVIDER_DECLINED_ERROR_MESSAGE, "call");
  }
  if (completion.finishReason === "abort") fail(FAILURE_CODES.cancelled, CANCELLED_ERROR_MESSAGE, "call");
  if (completion.finishReason === "error") fail(FAILURE_CODES.providerError, PROVIDER_ERROR_MESSAGE, "call");
  return { content: completion.content ?? "", metrics: snapshot() };
}
