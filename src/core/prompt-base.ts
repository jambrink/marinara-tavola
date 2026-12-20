import type { ValidationIssue } from "./issues.ts";

// Shared prompt measurement, fitting, and repair-packet helpers. Prompt
// budgets use actual JavaScript UTF-16 .length. Field limits stay in code
// points. There is no tokenizer and no stored full prompt.

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const CHILD_SAFETY_RULE =
  "Fixed safety rule. It overrides every campaign setting and instruction. Any character under 18 is clearly identified as a minor. Minors are never involved in sexual or adult content. Minors are never subjected to violence or harm in the story.";

// Unit-tested system message caps in UTF-16 units. System messages are never
// cut by the fitter.
export const PROMPT_SYSTEM_CAPS = Object.freeze({
  narrator: 5000,
  records: 4200,
  decision: 2500,
  plan: 3500,
  replan: 3500,
  chapterReplan: 3500,
  pitch: 2000,
  guided: 4000,
});

// Conservative UTF-16 budget used when the model context is unknown:
// 8000 tokens x 3 characters.
export const DEFAULT_PROMPT_CHARACTER_BUDGET = 24000;
export const UNKNOWN_PROMPT_CHARACTER_BUDGET = DEFAULT_PROMPT_CHARACTER_BUDGET;
export const UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET = DEFAULT_PROMPT_CHARACTER_BUDGET;

export interface PromptCut {
  cuts: string[];
}

export type PromptFitResult =
  | { ok: true; messages: PromptMessage[]; characters: number; cuts: string[] }
  | { ok: false; code: "prompt_capacity"; characters: number; maxCharacters: number; cuts: string[] };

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

export interface FitPromptByStepsInput<T> {
  state: T;
  render: (state: T) => PromptMessage[];
  maxCharacters: number;
  steps: readonly PromptFitStep<T>[];
}

// One shared deterministic fit engine. Steps run in declared order only while
// the measured request is over budget. Each step is a bounded state mutation.
export function fitPromptBySteps<T>(input: FitPromptByStepsInput<T>): PromptFitResult {
  const state = input.state;
  const cuts: string[] = [];
  const build = () => input.render(state);
  let messages = build();
  let characters = promptCharactersOf(messages);
  while (characters > input.maxCharacters) {
    let advanced = false;
    for (const step of input.steps) {
      if (!step.apply(state)) continue;
      cuts.push(step.code);
      messages = build();
      characters = promptCharactersOf(messages);
      advanced = true;
      break;
    }
    if (!advanced) break;
  }
  if (characters > input.maxCharacters) {
    return {
      ok: false,
      code: "prompt_capacity",
      characters,
      maxCharacters: input.maxCharacters,
      cuts,
    };
  }
  return { ok: true, messages, characters, cuts };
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
    lines.push(`- ${entry.path || "(root)"}: ${entry.code}`);
  }
  const errorText = truncateUtf16Units(lines.join("\n") || "- (root): invalid", errorTextMax);
  const previous = truncateUtf16Units(input.previousOutput, input.previousOutputMax);
  return {
    role: "user",
    content: `${input.instruction}\n\nFormat errors:\n${errorText}\n\nPrevious reply:\n${previous}\n\n${CHILD_SAFETY_RULE}`,
  };
}
