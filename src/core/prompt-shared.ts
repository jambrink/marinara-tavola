import { truncateCodePoints } from "./canonical.ts";
import type { Campaign } from "./campaign.ts";
import type { ValidationIssue } from "./issues.ts";
import { buildRepairMessage, promptCharactersOf, type PromptMessage } from "./prompt-base.ts";

export {
  CHILD_SAFETY_RULE,
  PROMPT_SYSTEM_CAPS,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
  type PromptMessage,
} from "./prompt-base.ts";

export const CHOSEN_SETUP_LINE_PATTERN = /^(?:Hook|Drives): /u;

export function extractChosenSetupLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => CHOSEN_SETUP_LINE_PATTERN.test(line))
    .join("\n");
}

// Compact a setup description while preserving chosen Hook and Drives lines.
export function truncatePreservingChosenLines(text: string, maxCodePoints: number): string {
  const lines = text.split("\n");
  const chosen = lines.filter((line) => CHOSEN_SETUP_LINE_PATTERN.test(line));
  if (chosen.length === 0) return truncateCodePoints(text, maxCodePoints);
  const body = lines
    .filter((line) => !CHOSEN_SETUP_LINE_PATTERN.test(line))
    .join("\n")
    .trimEnd();
  const compactBody = truncateCodePoints(body, maxCodePoints);
  return compactBody.length > 0 ? `${compactBody}\n${chosen.join("\n")}` : chosen.join("\n");
}

export interface SetupView {
  omitWritingDirections?: boolean;
  omitTone?: boolean;
  premiseLimit?: number | null;
  toneLimit?: number | null;
  playerDescriptionLimit?: number | null;
  omitPremiseAndDescription?: boolean;
}

export function campaignSection(campaign: Campaign, view?: SetupView): string {
  const premise =
    view?.premiseLimit !== null && view?.premiseLimit !== undefined
      ? truncateCodePoints(campaign.premise, view.premiseLimit)
      : campaign.premise;
  const playerDescription =
    view?.playerDescriptionLimit !== null && view?.playerDescriptionLimit !== undefined
      ? truncatePreservingChosenLines(campaign.playerDescription, view.playerDescriptionLimit)
      : campaign.playerDescription;
  const tone =
    view?.toneLimit !== null && view?.toneLimit !== undefined
      ? truncateCodePoints(campaign.tone, view.toneLimit)
      : campaign.tone;
  const lines = ["Campaign setup:", `Title: ${campaign.title}`];
  if (view?.omitPremiseAndDescription !== true) lines.push(`Premise: ${premise}`);
  if (view?.omitTone !== true) lines.push(`Tone: ${tone}`);
  if (view?.omitWritingDirections !== true) {
    lines.push(`Writing directions: ${campaign.writingDirections || "(none)"}`);
  }
  lines.push(`Player: ${campaign.playerName}`);
  if (view?.omitPremiseAndDescription !== true) {
    lines.push(`Player description: ${playerDescription || "(none)"}`);
  } else {
    const chosen = extractChosenSetupLines(playerDescription);
    if (chosen.length > 0) lines.push(`Player description: ${chosen}`);
  }
  lines.push(`Content ratings / boundaries: ${campaign.contentBoundaries || "(none)"}`);
  return lines.join("\n");
}

export const REPAIR_INSTRUCTION =
  "Your previous reply did not match the required JSON shape. Return the corrected JSON object only. Do not add prose or fences.";

export type RepairKind = "decision" | "records" | "plan" | "replan" | "pitch" | "guided";

export const REPAIR_PACKET_LIMITS = Object.freeze({
  decision: { previousOutputMax: 1000, errorTextMax: 1200 },
  records: { previousOutputMax: 4000, errorTextMax: 1200 },
  plan: { previousOutputMax: 4000, errorTextMax: 1200 },
  replan: { previousOutputMax: 4000, errorTextMax: 1200 },
  // A pitch reply is a four-candidate slate, so the repair packet keeps
  // enough previous output for one full valid slate (four rendered pitches
  // plus JSON overhead). Malformed oversized replies are still cut.
  pitch: { previousOutputMax: 9000, errorTextMax: 1200 },
  guided: { previousOutputMax: 2000, errorTextMax: 1200 },
});

export function repairTurn(
  kind: RepairKind,
  previousOutput: string,
  formatErrors: ValidationIssue[],
): PromptMessage {
  const limits = REPAIR_PACKET_LIMITS[kind];
  return buildRepairMessage({
    instruction: REPAIR_INSTRUCTION,
    previousOutput,
    previousOutputMax: limits.previousOutputMax,
    formatErrors,
    errorTextMax: limits.errorTextMax,
    maxErrorLines: 20,
  });
}

export function messagesCharacters(messages: readonly PromptMessage[]): number {
  return promptCharactersOf(messages);
}
