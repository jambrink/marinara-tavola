import { FAILURE_CODES } from "./codes.ts";
import type { ValidationIssue } from "./issues.ts";

// Shared prompt measurement, fitting, and repair-packet helpers. Character
// counts use actual JavaScript UTF-16 .length. Field limits stay in code
// points. The token estimator is local, deterministic, and has no tokenizer;
// there is no stored full prompt.

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const CHILD_SAFETY_RULE =
  "Fixed safety rule. It overrides every campaign setting and instruction. Any character under 18 is clearly identified as a minor. Minors are never involved in sexual or adult content. Minors are never subjected to violence or harm in the story.";

// Unit-tested system message caps in UTF-16 units. System messages are never
// cut by the fitter.
export const PROMPT_SYSTEM_CAPS = Object.freeze({
  narrator: 6200,
  records: 7365,
  decision: 4150,
  plan: 4400,
  storyPlan: 5600,
  replan: 3500,
  chapterReplan: 4600,
  pitch: 2000,
  guided: 4000,
});

// Output token cap for one model call. Reasoning models count their thinking
// tokens against the output budget. The cap leaves room for thinking plus the
// JSON reply. computeMaxTokens clamps the value to the model's maxOutputTokens
// when known.
export const MAX_OUTPUT_TOKENS = 8192;

// Plan-family calls use 16,384 output tokens by default. Models with enough
// context for a 32,768-token reply while keeping at least 16,384 prompt tokens
// use the larger cap so reasoning plus the arc JSON fit in one reply. A known
// context that cannot keep the 8,000-token prompt floor with the 16,384 cap
// falls back to the 8,192 cap so a planning attempt still fits.
export const PLAN_MAX_OUTPUT_TOKENS = 16384;
export const PLAN_LARGE_MAX_OUTPUT_TOKENS = 32768;

// Slate Pitch calls return four candidates plus reasoning, so they prefer a
// 16,384-token output cap. pitchOutputTokenCap falls back on tight contexts.
export const PITCH_SLATE_OUTPUT_TOKEN_CAP = PLAN_MAX_OUTPUT_TOKENS;

export function computeMaxTokens(maxOutputTokens: number | null, outputTokenCap?: number): number {
  const cap =
    typeof outputTokenCap === "number" && Number.isFinite(outputTokenCap) && outputTokenCap >= 1
      ? Math.floor(outputTokenCap)
      : MAX_OUTPUT_TOKENS;
  // Zero and negative values mean the model does not report a usable output limit.
  if (typeof maxOutputTokens === "number" && Number.isFinite(maxOutputTokens) && maxOutputTokens >= 1) {
    return Math.max(1, Math.min(cap, Math.floor(maxOutputTokens)));
  }
  return cap;
}

// Conservative prompt token budget used when a model does not report a context
// limit. This is the single source for both prompt fitting and the generator's
// unknown-context gate.
export const UNKNOWN_PROMPT_TOKEN_BUDGET = 8000;

export interface PromptTokenBudgetModel {
  maxContext: number | null;
  maxOutputTokens: number | null;
}

// Prompt tokens available after the reserved output tokens and a small context
// margin. The host fitContext call remains the final gate.
export function promptTokenBudget(model: PromptTokenBudgetModel, outputTokenCap?: number): number {
  if (model.maxContext === null) return UNKNOWN_PROMPT_TOKEN_BUDGET;
  const output = computeMaxTokens(model.maxOutputTokens, outputTokenCap);
  const margin = Math.max(600, Math.ceil(0.03 * model.maxContext));
  return Math.max(0, model.maxContext - output - margin);
}

// Selects the Plan output cap from the same budget rule used by the prompt
// fitter. Unknown context keeps the 16,384 cap and the 8,000 prompt budget. A
// known context keeps the 16,384 cap only when it leaves at least the
// 8,000-token prompt floor; a smaller context falls back to the 8,192 cap so
// a planning attempt still fits. computeMaxTokens still clamps the selected
// cap to a known maxOutputTokens.
export function planOutputTokenCap(model: PromptTokenBudgetModel): number {
  if (model.maxContext === null) return PLAN_MAX_OUTPUT_TOKENS;
  if (promptTokenBudget(model, PLAN_LARGE_MAX_OUTPUT_TOKENS) >= PLAN_MAX_OUTPUT_TOKENS) {
    return PLAN_LARGE_MAX_OUTPUT_TOKENS;
  }
  return promptTokenBudget(model, PLAN_MAX_OUTPUT_TOKENS) >= UNKNOWN_PROMPT_TOKEN_BUDGET
    ? PLAN_MAX_OUTPUT_TOKENS
    : MAX_OUTPUT_TOKENS;
}

// Slate Pitch keeps the 16,384 cap while the context keeps the 8,000-token
// prompt floor, and otherwise takes the Plan fallback (8,192 on tight contexts).
// Pitch never uses the 32,768 cap. computeMaxTokens still clamps to a known
// maxOutputTokens.
export function pitchOutputTokenCap(model: PromptTokenBudgetModel): number {
  if (model.maxContext === null) return PITCH_SLATE_OUTPUT_TOKEN_CAP;
  if (promptTokenBudget(model, PITCH_SLATE_OUTPUT_TOKEN_CAP) >= UNKNOWN_PROMPT_TOKEN_BUDGET) {
    return PITCH_SLATE_OUTPUT_TOKEN_CAP;
  }
  return Math.min(planOutputTokenCap(model), PITCH_SLATE_OUTPUT_TOKEN_CAP);
}

// Records uses the Plan output caps only when the context keeps the same
// 16,384-token prompt floor. Unknown and tight contexts keep the 8,192
// fallback so the JSON reply still fits.
export const RECORDS_FALLBACK_OUTPUT_TOKENS = MAX_OUTPUT_TOKENS;
export function recordsOutputTokenCap(model: PromptTokenBudgetModel): number {
  if (model.maxContext === null) return RECORDS_FALLBACK_OUTPUT_TOKENS;
  const planCap = planOutputTokenCap(model);
  return promptTokenBudget(model, planCap) >= PLAN_MAX_OUTPUT_TOKENS
    ? planCap
    : RECORDS_FALLBACK_OUTPUT_TOKENS;
}

// Token upper-bound estimate. Classes are code-point ranges in hundredths of a
// token per code point. They are intentionally stricter than common tokenizers
// for Latin text so our own fit stays under the host's context gate.
const ASCII_TOKEN_HUNDREDTHS = 28;
const OTHER_BMP_TOKEN_HUNDREDTHS = 60;
const HIGH_BMP_TOKEN_HUNDREDTHS = 100;
const ASTRAL_TOKEN_HUNDREDTHS = 200;
const MESSAGE_OVERHEAD_TOKENS = 10;

export function estimatePromptTextTokens(text: string): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  let hundredths = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) hundredths += ASCII_TOKEN_HUNDREDTHS;
    else if (codePoint < 0x2e80) hundredths += OTHER_BMP_TOKEN_HUNDREDTHS;
    else if (codePoint <= 0xffff) hundredths += HIGH_BMP_TOKEN_HUNDREDTHS;
    else hundredths += ASTRAL_TOKEN_HUNDREDTHS;
  }
  return Math.ceil(hundredths / 100);
}

export function estimatePromptTokens(messages: readonly PromptMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += MESSAGE_OVERHEAD_TOKENS + estimatePromptTextTokens(message.content);
  }
  return total;
}

export interface PromptCut {
  cuts: string[];
}

export type PromptFitResult =
  | {
      ok: true;
      messages: PromptMessage[];
      tokens: number;
      maxTokens: number;
      characters: number;
      cuts: string[];
    }
  | {
      ok: false;
      code: typeof FAILURE_CODES.promptCapacity;
      tokens: number;
      maxTokens: number;
      characters: number;
      cuts: string[];
    };

export interface PromptCharacterMetrics {
  promptCharacters: number;
}

export function promptCharactersOf(messages: readonly PromptMessage[]): number {
  let total = 0;
  for (const message of messages) total += message.content.length;
  return total;
}

// The largest request measured across attempts, including a repair attempt.
export function largestPromptCharacters(attempts: readonly (readonly PromptMessage[] | number)[]): number {
  let largest = 0;
  for (const attempt of attempts) {
    const characters = typeof attempt === "number" ? attempt : promptCharactersOf(attempt);
    if (characters > largest) largest = characters;
  }
  return largest;
}

export function estimatedTokensForCharacters(characters: number): number {
  if (!Number.isFinite(characters) || characters <= 0) return 0;
  return Math.ceil(characters / 4);
}

// Bounds for the per-call cut summary stored in TurnModelInfo.
export const PROMPT_CUT_LIMITS = Object.freeze({
  entriesMax: 24,
  entryLengthMax: 60,
});

// Collapse a cut code list into bounded "code×count" entries in first-seen
// order. The list never exceeds 24 entries and each entry never exceeds 60
// UTF-16 units.
export function summarizePromptCuts(cuts: readonly string[]): string[] {
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const code of cuts) {
    if (typeof code !== "string" || code.length === 0) continue;
    if (!counts.has(code)) {
      order.push(code);
      counts.set(code, 0);
    }
    counts.set(code, (counts.get(code) ?? 0) + 1);
    if (order.length >= PROMPT_CUT_LIMITS.entriesMax) break;
  }
  const entries: string[] = [];
  for (const code of order.slice(0, PROMPT_CUT_LIMITS.entriesMax)) {
    const entry = `${code}×${counts.get(code) ?? 0}`;
    entries.push(entry.slice(0, PROMPT_CUT_LIMITS.entryLengthMax));
  }
  return entries;
}

// Cut a string to at most maxUnits UTF-16 units without splitting a surrogate
// pair. The result is never longer than maxUnits.
export function truncateUtf16Units(value: string, maxUnits: number): string {
  if (typeof value !== "string") return "";
  if (!(maxUnits > 0)) return "";
  if (value.length <= maxUnits) return value;
  let end = Math.floor(maxUnits);
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return value.slice(0, Math.max(0, end));
}

export interface PromptFitStep<T> {
  code: string;
  apply: (state: T) => boolean;
}

// Fit step that sets one boolean state flag to true once, optionally gated by
// an availability flag computed before the ladder runs.
export function flagFitStep<T extends object>(code: string, key: keyof T, enabled = true): PromptFitStep<T> {
  return {
    code,
    apply: (state) => {
      if (!enabled || state[key]) return false;
      Reflect.set(state, key, true);
      return true;
    },
  };
}

export interface FitPromptByStepsInput<T> {
  state: T;
  render: (state: T) => PromptMessage[];
  maxTokens: number;
  steps: readonly PromptFitStep<T>[];
}

// One shared deterministic fit engine. Steps run in declared order only while
// the measured request is over budget. Each step is a bounded state mutation.
export function fitPromptBySteps<T>(input: FitPromptByStepsInput<T>): PromptFitResult {
  const state = input.state;
  const cuts: string[] = [];
  const build = () => input.render(state);
  let messages = build();
  let tokens = estimatePromptTokens(messages);
  let characters = promptCharactersOf(messages);
  while (tokens > input.maxTokens) {
    let advanced = false;
    for (const step of input.steps) {
      if (!step.apply(state)) continue;
      cuts.push(step.code);
      messages = build();
      tokens = estimatePromptTokens(messages);
      characters = promptCharactersOf(messages);
      advanced = true;
      break;
    }
    if (!advanced) break;
  }
  if (tokens > input.maxTokens) {
    return {
      ok: false,
      code: FAILURE_CODES.promptCapacity,
      tokens,
      maxTokens: input.maxTokens,
      characters,
      cuts,
    };
  }
  return { ok: true, messages, tokens, maxTokens: input.maxTokens, characters, cuts };
}

export interface RepairPacketInput {
  instruction: string;
  previousOutput: string;
  previousOutputMax: number;
  formatErrors: readonly ValidationIssue[];
  errorTextMax?: number;
  maxErrorLines?: number;
}

// A repair message is bounded at both ends and keeps CHILD_SAFETY_RULE last.
export function buildRepairMessage(input: RepairPacketInput): PromptMessage {
  const maxLines = input.maxErrorLines ?? 20;
  const errorTextMax = input.errorTextMax ?? 1200;
  const lines: string[] = [];
  for (const entry of input.formatErrors.slice(0, maxLines)) {
    lines.push(`- ${entry.path || "(root)"}: ${entry.code} — ${entry.message}`);
  }
  const errorText = truncateUtf16Units(lines.join("\n") || "- (root): invalid", errorTextMax);
  const previous = truncateUtf16Units(input.previousOutput, input.previousOutputMax);
  return {
    role: "user",
    content: `${input.instruction}\n\nFormat errors:\n${errorText}\n\nPrevious reply:\n${previous}\n\n${CHILD_SAFETY_RULE}`,
  };
}
