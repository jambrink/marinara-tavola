import type { Campaign } from "./campaign.ts";
import type { CheckBand, CheckOffer, CheckResult } from "./check.ts";
import type { ValidationIssue } from "./issues.ts";
import type { ActActionKind } from "./limits.ts";
import type { TurnMove } from "./moves.ts";
import type { ProbeAction, ValidatedBeat } from "./response.ts";
import { PLAYER_REF, PROOF_SCENE, type ProbeMode } from "./proof-scene.ts";
import type { PendingMove, WorldCarriedEvent, WorldSnapshot } from "./world.ts";

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const CHILD_SAFETY_RULE =
  "Fixed safety rule. It overrides every campaign setting and instruction. Any character under 18 is clearly identified as a minor. Minors are never involved in sexual or adult content. Minors are never subjected to violence or harm in the story.";

export const GM_CONTRACT_TEXT = [
  "You are the Game Master for a tabletop campaign.",
  "Return one JSON object only. Do not add markdown fences or text outside the JSON object.",
  "Write the story beats for the player action. Keep every field inside its stated limits.",
  "Refer to an existing record by its short id from Current records, such as npc:1, quest:1, pressure:1, or fact:1.",
  `Refer to the player with the token ${PLAYER_REF} in a fact about value or in scene present.`,
  `Use ${PLAYER_REF} only in a fact about value or in scene present. Do not use it as a giver, actor, involved entry, or pressure link.`,
  "Use response-local references new:npc:0, new:quest:0, or new:pressure:0 for records created in the same response. The number is the create index in its response array.",
  "Pressure creation is allowed in the opening response only.",
  "Put choices only in the top-level choices array with kind and text. Never put a check inside a choice, a beat, or changes. Put a check only in the top-level check field.",
  "For a Try action, include one valid top-level check. Say and Do actions do not need a check.",
  "Use pressure nextMove for a pressure's next action. Use NPC nextAction for an NPC's intended action.",
  "Use exact record ids from Current records in updates and references. Only code allocates new record ids.",
  "Close an active fact with op close and its exact fact id. Closed facts cannot be reopened.",
  "When a world move is presented, acknowledge it with top-level moveAck using its exact move id and outcome shown, changed, or deferred.",
  "Only the listed fields are allowed. Unknown fields are dropped. Protected fields reject their operation. Never supply persistent record ids, dice results, clocks, cadences, or seeds.",
  "Normally write 4 to 8 beats and 2 to 4 choices. These are targets, not hard limits.",
].join("\n");

export const RESPONSE_SCHEMA_TEXT = [
  "Response JSON shape:",
  "{",
  '  "beats": [ { "kind": "narration|dialogue|thought|whisper", "speaker"?: string, "text": string, "expression"?: string } ],',
  '  "recap": string (at most 300 characters),',
  '  "choices": [ { "kind": "say|do|try", "text": string } ],',
  '  "check"?: { "count": 1..12, "sides": 2..100, "successAt": int, "costAt": int, "stake": string, "onCost": string, "onMiss": string, "pressureId"?: "pressure id" },',
  '  "moveAck"?: { "moveId": string, "outcome": "shown|changed|deferred" },',
  '  "changes": {',
  '    "npcs": [',
  '      { "op": "create", "ref": "new:npc:0", "name": string, "role"?: string, "summary"?: string, "appearance"?: string, "speech"?: string, "want"?: string, "nextAction"?: string, "status"?: string },',
  '      { "op": "update", "id": "npc id", "changes": { "name"?: string, "role"?: string, "summary"?: string, "appearance"?: string, "speech"?: string, "want"?: string, "nextAction"?: string, "status"?: string } }',
  "    ],",
  '    "quests": [',
  '      { "op": "create", "ref": "new:quest:0", "title": string, "kind": "main|side|personal", "objective": string, "stakes"?: string, "giver"?: "npc id", "involved"?: ["npc id"], "pressureId"?: "pressure id" },',
  '      { "op": "update", "id": "quest id", "changes": { "title"?: string, "objective"?: string, "stakes"?: string, "status"?: "offered|active|resolved|failed|abandoned", "pressureId"?: "pressure id" } }',
  "    ],",
  '    "facts": [',
  '      { "op": "add", "text": string, "kind"?: "promise|debt|injury|condition|possession|revelation|other", "about"?: "record id or player" },',
  '      { "op": "close", "id": "fact id" }',
  "    ],",
  '    "pressures": [',
  '      { "op": "create", "ref": "new:pressure:0", "name": string, "goal": string, "nextMove": string, "sign": string, "consequence": string, "actor"?: "npc id" },',
  '      { "op": "update", "id": "pressure id", "changes": { "goal"?: string, "nextMove"?: string, "sign"?: string, "consequence"?: string, "status"?: "active|resolved|dormant" } }',
  "    ],",
  '    "scene"?: { "location": string, "present"?: ["npc id or player"] }',
  "  }",
  "}",
  "A record id is a short id from Current records (for example npc:1), a response-local reference (new:npc:0, new:quest:0, or new:pressure:0), or the token player where allowed.",
  "Only the listed fields are allowed. Unknown fields are rejected.",
  "Limits: 1 to 24 beats, at most 4 choices, at most 4 operations per kind, at most 12 operations total.",
  "A check must satisfy count < costAt < successAt <= count * sides.",
  "A Try action response must include one valid top-level check.",
].join("\n");

export const SYSTEM_MESSAGE_TEXT = [GM_CONTRACT_TEXT, RESPONSE_SCHEMA_TEXT, CHILD_SAFETY_RULE].join("\n\n");

export const PROBE_ACTION_INSTRUCTION =
  "The player acts now. Write the next beats and the structured changes for this action.";

export const OPENING_INSTRUCTION = [
  "This is the opening response. Establish the starting scene and cast.",
  "Create at least one NPC, one main quest, and a scene location.",
  "Create two or three active pressures. One pressure is accepted with a notice. Zero pressures fails.",
  "Write no top-level check and no moveAck in the opening response.",
  "Use the exact response-local reference forms new:npc:0, new:pressure:0, and new:quest:0. The number is the zero-based create index in that kind array.",
  "Use nextMove for a pressure's next action and nextAction for an NPC's intended action.",
  "Pressure cadence and clocks are assigned by code. Do not send clock or cadence values.",
].join("\n");

function campaignSection(campaign: Campaign): string {
  return [
    "Campaign setup:",
    `Title: ${campaign.title}`,
    `Premise: ${campaign.premise}`,
    `Tone: ${campaign.tone}`,
    `Writing directions: ${campaign.writingDirections || "(none)"}`,
    `Player: ${campaign.playerName}`,
    `Player description: ${campaign.playerDescription || "(none)"}`,
    `Content ratings / boundaries: ${campaign.contentBoundaries || "(none)"}`,
  ].join("\n");
}

function systemMessage(): PromptMessage {
  return { role: "system", content: SYSTEM_MESSAGE_TEXT };
}

function currentRecordsSection(mode: ProbeMode): string {
  if (mode === "opening") {
    return "Current records: none. This is the opening response. Pressure creation is allowed.";
  }
  const lines = ["Current records (use these short ids in updates and references):"];
  for (const npc of PROOF_SCENE.npcs) {
    lines.push(
      `- NPC ${npc.id} (${npc.status}): name ${npc.name} | role ${npc.role} | summary ${npc.summary} | appearance ${npc.appearance} | speech ${npc.speech} | want ${npc.want} | nextAction ${npc.nextAction}`,
    );
  }
  for (const quest of PROOF_SCENE.quests) {
    lines.push(
      `- Quest ${quest.id} (${quest.status}): title ${quest.title} | kind ${quest.kind} | objective ${quest.objective} | stakes ${quest.stakes} | giver ${quest.giver} | involved ${quest.involved.join(",")}`,
    );
  }
  for (const pressure of PROOF_SCENE.pressures) {
    lines.push(
      `- Pressure ${pressure.id} (${pressure.status}): name ${pressure.name} | goal ${pressure.goal} | nextMove ${pressure.nextMove} | sign ${pressure.sign} | consequence ${pressure.consequence} | actor ${pressure.actor}`,
    );
  }
  for (const fact of PROOF_SCENE.facts) {
    lines.push(`- Fact ${fact.id}: kind ${fact.kind} | about ${fact.about} | text ${fact.text}`);
  }
  lines.push(
    `- Scene: location ${PROOF_SCENE.scene.location} | present ${PROOF_SCENE.scene.present.join(",")}`,
  );
  return lines.join("\n");
}

function actionSection(action: ProbeAction): string {
  const label = action.kind === "say" ? "Say" : action.kind === "do" ? "Do" : "Try";
  return [`Player action (${label}):`, action.text].join("\n");
}

function instructionFor(mode: ProbeMode): string {
  return mode === "opening" ? OPENING_INSTRUCTION : PROBE_ACTION_INSTRUCTION;
}

export function buildProbeMessages(
  campaign: Campaign,
  action: ProbeAction,
  options: { mode?: ProbeMode } = {},
): PromptMessage[] {
  const mode = options.mode ?? "opening";
  return [
    systemMessage(),
    {
      role: "user",
      content: `${campaignSection(campaign)}\n\n${currentRecordsSection(mode)}\n\n${actionSection(action)}\n\n${instructionFor(mode)}`,
    },
  ];
}

export const REPAIR_INSTRUCTION =
  "Your previous reply did not match the required JSON shape. Return the corrected JSON object only. Do not add prose or fences.";

function repairTurn(
  campaign: Campaign,
  previousOutput: string,
  formatErrors: ValidationIssue[],
): PromptMessage {
  const errorLines = formatErrors
    .slice(0, 20)
    .map((entry) => `- ${entry.path || "(root)"}: ${entry.code}`)
    .join("\n");
  const previous = previousOutput.slice(0, 12000);
  return {
    role: "user",
    content: `${REPAIR_INSTRUCTION}\n\nFormat errors:\n${errorLines || "- (root): invalid"}\n\nPrevious reply:\n${previous}`,
  };
}

export function buildOpeningMessages(
  campaign: Campaign,
  options: { regeneration?: boolean } = {},
): PromptMessage[] {
  const sections = [
    campaignSection(campaign),
    currentRecordsSection("opening"),
    ...(options.regeneration ? [regenerationFactsSection({ check: null, move: null })] : []),
    OPENING_INSTRUCTION,
  ];
  return [
    systemMessage(),
    {
      role: "user",
      content: sections.join("\n\n"),
    },
  ];
}

export function buildOpeningRepairMessages(input: {
  campaign: Campaign;
  previousOutput: string;
  formatErrors: ValidationIssue[];
  regeneration?: boolean;
}): PromptMessage[] {
  const sections = [
    campaignSection(input.campaign),
    currentRecordsSection("opening"),
    ...(input.regeneration ? [regenerationFactsSection({ check: null, move: null })] : []),
    OPENING_INSTRUCTION,
  ];
  return [
    systemMessage(),
    {
      role: "user",
      content: sections.join("\n\n"),
    },
    repairTurn(input.campaign, input.previousOutput, input.formatErrors),
  ];
}

export function buildRepairMessages(input: {
  campaign: Campaign;
  action: ProbeAction;
  previousOutput: string;
  formatErrors: ValidationIssue[];
  mode?: ProbeMode;
}): PromptMessage[] {
  const mode = input.mode ?? "opening";
  return [
    systemMessage(),
    {
      role: "user",
      content: `${campaignSection(input.campaign)}\n\n${currentRecordsSection(mode)}\n\n${actionSection(input.action)}\n\n${instructionFor(mode)}`,
    },
    repairTurn(input.campaign, input.previousOutput, input.formatErrors),
  ];
}

export function formatErrorsSummary(errors: ValidationIssue[]): string {
  return errors.map((entry) => `${entry.path || "(root)"}:${entry.code}`).join(",");
}

// Ordinary act prompt. The caller passes only already-loaded data: campaign
// setup, the parent snapshot, path recaps, and recent turn summaries. The
// builder never needs a Turn list.

export const ACT_INSTRUCTION = [
  "Continue the story from the current state for the player action.",
  "Use exact ids from Current records in every update and reference. Only code allocates new record ids.",
  "Do not create pressures outside the opening response.",
  "Close an active fact with op close and its exact fact id when the story resolves it.",
  "Use nextMove for a pressure's next action and nextAction for an NPC's intended action.",
  "Use response-local references new:npc:N and new:quest:N only for records created in this same response.",
  `Use ${PLAYER_REF} only in a fact about value or in scene present.`,
  "For a Try action, include one valid top-level check in the check field. Do not put a check in a choice or in prose.",
  "When a world move is presented, show it, change it so its consequence still happens in an altered form, or defer it. Reply with top-level moveAck using the exact moveId and outcome shown, changed, or deferred.",
  "Normally write 4 to 8 beats and 2 to 4 choices. These are targets, not hard limits.",
].join("\n");

export const TRY_INSTRUCTION = [
  "This is a Try action. You must include exactly one valid top-level check object.",
  "Put the check in the top-level check field, never inside a choice, a beat, or changes.",
  "The check needs count, sides, successAt, costAt, stake, onCost, onMiss, and an optional pressureId.",
  "Show the stake, the cost of success, and the miss consequence before the roll. Do not decide the outcome in the beats.",
].join("\n");

export const ROLL_INSTRUCTION =
  "Resolve the check result below as an established fact. Narrate the story beats and changes around it. Do not change the dice, total, band, stake, or consequences. Do not add a new check.";

export const BACK_OFF_INSTRUCTION =
  "The player withdraws from the stake instead of resolving the check. Narrate the withdrawal, the refusal, and what it changes in the scene. Do not add a new check or invent any check resolution.";

export interface ActPromptRecap {
  storyPoint: number;
  recap: string;
}

export interface ActPromptTurn {
  storyPoint: number;
  action: { kind: ActActionKind; text: string } | null;
  beats: readonly ValidatedBeat[];
  // A revealed roll stays in the recent-turn window for later GM prompts.
  roll?: { dice: readonly number[]; total: number; band: CheckBand } | null;
  backOff?: boolean;
}

export interface ActPromptRoll {
  checkId: string;
  offer: CheckOffer;
  result: CheckResult;
}

export interface ActPromptBackOff {
  checkId: string;
  offer: CheckOffer;
}

export interface RegenerationPromptFacts {
  // null means no check is allowed in the regenerated turn.
  check: CheckOffer | null;
  // null means no world move applies to the regenerated turn.
  move: TurnMove | null;
}

export interface ActPromptInput {
  campaign: Campaign;
  snapshot: WorldSnapshot;
  pathRecaps: readonly ActPromptRecap[];
  recentTurns: readonly ActPromptTurn[];
  action?: { kind: ActActionKind; text: string } | null;
  carriedEvents?: readonly WorldCarriedEvent[];
  // The world move delivered to this model Turn, if any.
  move?: PendingMove | null;
  roll?: ActPromptRoll | null;
  backOff?: ActPromptBackOff | null;
  regeneration?: RegenerationPromptFacts | null;
}

export interface ActPromptCut {
  recapsDropped: number;
  recentTurnsDropped: number;
  inactiveNpcsStubbed: number;
  inactiveNpcsRemoved: number;
}

export type ActPromptFitResult =
  | {
      ok: true;
      messages: PromptMessage[];
      characters: number;
      cut: ActPromptCut;
    }
  | {
      ok: false;
      code: "prompt_capacity";
      characters: number;
      maxCharacters: number;
      cut: ActPromptCut;
    };

type InactiveNpcMode = "full" | "stub" | "omit";

interface ActPromptView {
  recaps: readonly ActPromptRecap[];
  recentTurns: readonly ActPromptTurn[];
  inactiveNpcMode: InactiveNpcMode;
}

function actionKindLabel(kind: ActActionKind | "try"): string {
  return kind === "say" ? "Say" : kind === "do" ? "Do" : "Try";
}

function snapshotRecordsSection(snapshot: WorldSnapshot, inactiveNpcMode: InactiveNpcMode): string {
  const lines = ["Current records (use these exact short ids in updates and references):"];
  for (const npc of snapshot.npcs) {
    if (npc.status === "active") {
      lines.push(
        `- NPC ${npc.id} (${npc.status}): name ${npc.name}${npc.role !== undefined ? ` | role ${npc.role}` : ""}${npc.summary !== undefined ? ` | summary ${npc.summary}` : ""}${npc.appearance !== undefined ? ` | appearance ${npc.appearance}` : ""}${npc.speech !== undefined ? ` | speech ${npc.speech}` : ""}${npc.want !== undefined ? ` | want ${npc.want}` : ""}${npc.nextAction !== undefined ? ` | nextAction ${npc.nextAction}` : ""}`,
      );
      continue;
    }
    if (inactiveNpcMode === "omit") continue;
    if (inactiveNpcMode === "stub") {
      lines.push(`- NPC ${npc.id} (${npc.status}): name ${npc.name}`);
      continue;
    }
    lines.push(
      `- NPC ${npc.id} (${npc.status}): name ${npc.name}${npc.role !== undefined ? ` | role ${npc.role}` : ""}${npc.summary !== undefined ? ` | summary ${npc.summary}` : ""}${npc.appearance !== undefined ? ` | appearance ${npc.appearance}` : ""}${npc.speech !== undefined ? ` | speech ${npc.speech}` : ""}${npc.want !== undefined ? ` | want ${npc.want}` : ""}${npc.nextAction !== undefined ? ` | nextAction ${npc.nextAction}` : ""}`,
    );
  }
  for (const quest of snapshot.quests) {
    lines.push(
      `- Quest ${quest.id} (${quest.status}, ${quest.kind}): title ${quest.title} | objective ${quest.objective}${quest.stakes !== undefined ? ` | stakes ${quest.stakes}` : ""}${quest.giverId !== undefined ? ` | giver ${quest.giverId}` : ""} | involved ${quest.involvedIds.join(",")}${quest.pressureId !== undefined ? ` | pressureId ${quest.pressureId}` : ""}`,
    );
  }
  for (const pressure of snapshot.pressures) {
    lines.push(
      `- Pressure ${pressure.id} (${pressure.status}, clock ${pressure.clock.filled}/${pressure.clock.segments}): name ${pressure.name} | goal ${pressure.goal} | nextMove ${pressure.nextMove} | sign ${pressure.sign} | consequence ${pressure.consequence}${pressure.actorId !== undefined ? ` | actor ${pressure.actorId}` : ""}`,
    );
  }
  for (const fact of snapshot.facts) {
    lines.push(
      `- Fact ${fact.id} (${fact.status}): text ${fact.text}${fact.kind !== undefined ? ` | kind ${fact.kind}` : ""}${fact.aboutId !== undefined ? ` | about ${fact.aboutId}` : ""}`,
    );
  }
  lines.push(`- Scene: location ${snapshot.scene.location} | present ${snapshot.scene.presentIds.join(",")}`);
  return lines.join("\n");
}

function recapsSection(recaps: readonly ActPromptRecap[]): string {
  if (recaps.length === 0) return "";
  const lines = ["Earlier recaps:"];
  for (const entry of recaps) {
    lines.push(`- Story point ${entry.storyPoint}: ${entry.recap}`);
  }
  return lines.join("\n");
}

function recentTurnsSection(turns: readonly ActPromptTurn[]): string {
  if (turns.length === 0) return "";
  const lines = ["Recent turns:"];
  for (const turn of turns) {
    if (turn.roll) {
      lines.push(`- Story point ${turn.storyPoint} (Roll): resolved check`);
      lines.push(
        `  Roll: dice ${turn.roll.dice.join(", ")}. Total: ${turn.roll.total}. Band: ${bandLabel(turn.roll.band)}.`,
      );
    } else if (turn.backOff) {
      lines.push(`- Story point ${turn.storyPoint} (Back off): withdrew from the stake`);
    } else if (turn.action === null) {
      lines.push(`- Story point ${turn.storyPoint} (Opening): Opening scene`);
    } else {
      lines.push(
        `- Story point ${turn.storyPoint} (${actionKindLabel(turn.action.kind)}): ${turn.action.text}`,
      );
    }
    for (const beat of turn.beats) {
      const speaker = beat.speaker !== undefined ? ` (${beat.speaker})` : "";
      lines.push(`  ${beat.kind}${speaker}: ${beat.text}`);
    }
  }
  return lines.join("\n");
}

function actActionSection(action: { kind: ActActionKind; text: string }): string {
  return [`Player action (${actionKindLabel(action.kind)}):`, action.text].join("\n");
}

function carriedEventsSection(events: readonly WorldCarriedEvent[] | undefined): string {
  if (!events || events.length === 0) return "";
  const lines = [
    "Carried events (established must-address facts. Include each one in the story and do not change or ignore it):",
  ];
  for (const event of events) {
    if (event.kind === "pressure_triggered") {
      lines.push(
        `- Pressure ${event.pressureId} triggered at story point ${event.storyPoint} (ref ${event.ref}). Stored consequence: ${event.consequence}`,
      );
    } else {
      lines.push(
        `- World move ${event.ref} for pressure ${event.pressureId} happened offscreen at story point ${event.storyPoint}: ${event.text}`,
      );
    }
  }
  return lines.join("\n");
}

function moveSection(move: PendingMove | null | undefined): string {
  if (!move) return "";
  const lines = [
    "World move for this turn (established event):",
    `- Move id: ${move.id}`,
    `- Pressure ${move.pressureId}: ${move.text}`,
  ];
  if (move.deliveries === 1) {
    lines.push("- This is delivery 2 of 2. If you do not show or change it now, it happens offscreen.");
  }
  lines.push(
    "- Show the move, change it so its consequence still happens in an altered form, or defer it.",
    `- Reply with top-level moveAck: { "moveId": "${move.id}", "outcome": "shown" | "changed" | "deferred" } using the exact move id.`,
  );
  return lines.join("\n");
}

export const REGENERATION_INSTRUCTION = [
  "Regenerate this turn from the current state for the player action.",
  "Use exact ids from Current records in every update and reference. Only code allocates new record ids.",
  "Do not create pressures outside the opening response.",
  "Close an active fact with op close and its exact fact id when the story resolves it.",
  "Use nextMove for a pressure's next action and nextAction for an NPC's intended action.",
  "Use response-local references new:npc:N and new:quest:N only for records created in this same response.",
  `Use ${PLAYER_REF} only in a fact about value or in scene present.`,
  "The copied check offer and copied world-move outcome in Regeneration facts are established. Keep the new prose consistent with them and do not change their state effect.",
  "Do not output a new or different check or moveAck. Only the prose, choices, recap, and accepted record operations may vary.",
  "Normally write 4 to 8 beats and 2 to 4 choices. These are targets, not hard limits.",
].join("\n");

const COPIED_CHECK_STAKES_INSTRUCTION =
  "Show the stake, the cost of success, and the miss consequence before the roll. Do not decide the outcome in the beats.";

function regenerationInstructionFor(facts: RegenerationPromptFacts): string {
  if (facts.check === null) return REGENERATION_INSTRUCTION;
  return `${REGENERATION_INSTRUCTION}\n${COPIED_CHECK_STAKES_INSTRUCTION}`;
}

function moveOutcomeLabel(outcome: TurnMove["outcome"]): string {
  if (outcome === "missing") return "missing acknowledgement";
  return outcome;
}

function regenerationFactsSection(facts: RegenerationPromptFacts): string {
  const lines = ["Regeneration facts (established; do not change them):"];
  if (facts.check !== null) {
    const offer = facts.check;
    lines.push(
      `- Copied check offer: ${offer.count}d${offer.sides}; Success at ${offer.successAt} or more; Success with a cost at ${offer.costAt} or more; Stake: ${offer.stake}; Cost: ${offer.onCost}; Miss: ${offer.onMiss}${offer.pressureId !== undefined ? `; Linked pressure: ${offer.pressureId}` : ""}.`,
    );
  } else {
    lines.push("- No check is allowed in this regenerated turn. Do not add a check.");
  }
  if (facts.move !== null) {
    const move = facts.move;
    lines.push(
      `- Copied world-move outcome: Move id: ${move.id}; Pressure ${move.pressureId}: ${move.text}; Delivery: ${move.delivery} of 2; Outcome: ${moveOutcomeLabel(move.outcome)}; Acknowledgement: ${move.ack ?? "none"}.`,
    );
  } else {
    lines.push("- No world move applies to this regenerated turn. Do not add or select a world move.");
  }
  lines.push("- Do not output a check or moveAck in your reply; these copied facts cannot change.");
  return lines.join("\n");
}

function bandLabel(band: CheckBand): string {
  if (band === "success") return "Success";
  if (band === "cost") return "Success with a cost";
  return "Miss";
}

function rollSection(roll: ActPromptRoll, snapshot: WorldSnapshot): string {
  const { offer, result } = roll;
  const lines = [
    "Resolving check (established facts; do not change them):",
    `- Check id: ${roll.checkId}`,
    `- Formula: ${offer.count}d${offer.sides}`,
    `- Thresholds: Success at ${offer.successAt} or more; Success with a cost at ${offer.costAt} or more.`,
    `- Stake: ${offer.stake}`,
    `- Revealed dice: ${result.dice.join(", ")}. Total: ${result.total}. Band: ${bandLabel(result.band)}.`,
  ];
  if (result.band === "success") {
    lines.push(
      "- The result is Success. Narrate the stake achieved. Do not change the result or thresholds.",
    );
  } else if (result.band === "cost") {
    lines.push(
      `- The result is Success with a cost. You must include the declared cost: ${offer.onCost}. Do not change the result or thresholds.`,
    );
  } else {
    lines.push(
      `- The result is Miss. You must include the declared miss consequence: ${offer.onMiss}. Do not change the result or thresholds.`,
    );
    if (offer.pressureId !== undefined) {
      const pressure = snapshot.pressures.find((entry) => entry.id === offer.pressureId);
      if (pressure && (pressure.status === "active" || pressure.status === "dormant")) {
        const segments = pressure.clock.segments;
        const filled = Math.min(segments, pressure.clock.filled + 1);
        lines.push(
          `- Linked pressure ${pressure.id} (${pressure.name}) advances its clock from ${pressure.clock.filled}/${segments} to ${filled}/${segments}.`,
        );
        if (filled === segments) {
          lines.push(
            `- Linked pressure ${pressure.id} triggers. Its stored consequence is: ${pressure.consequence}`,
          );
        }
      }
    }
  }
  return lines.join("\n");
}

function backOffSection(backOff: ActPromptBackOff): string {
  return [
    "Back off from the pending check (established):",
    `- Check id: ${backOff.checkId}`,
    `- Stake: ${backOff.offer.stake}`,
    "- The player withdraws from the stake and does not resolve the check. Narrate the withdrawal, the refusal, and what it changes in the scene.",
    "- State no resolution and invent nothing about the check.",
  ].join("\n");
}

function sortRecaps(recaps: readonly ActPromptRecap[]): ActPromptRecap[] {
  return [...recaps].sort((left, right) => left.storyPoint - right.storyPoint);
}

function sortRecentTurns(turns: readonly ActPromptTurn[]): ActPromptTurn[] {
  return [...turns].sort((left, right) => left.storyPoint - right.storyPoint);
}

function renderActMessages(input: ActPromptInput, view: ActPromptView): PromptMessage[] {
  const events = input.carriedEvents ?? input.snapshot.carriedEvents;
  const regeneration = input.regeneration ?? null;
  let resolutionSection = "";
  let instruction = ACT_INSTRUCTION;
  let trySection = "";
  if (input.roll) {
    resolutionSection = rollSection(input.roll, input.snapshot);
    instruction = ROLL_INSTRUCTION;
  } else if (input.backOff) {
    resolutionSection = backOffSection(input.backOff);
    instruction = BACK_OFF_INSTRUCTION;
  } else if (input.action) {
    resolutionSection = actActionSection(input.action);
    if (regeneration !== null) {
      instruction = regenerationInstructionFor(regeneration);
    } else if (input.action.kind === "try") {
      trySection = TRY_INSTRUCTION;
    }
  }
  const moveOrRegenerationSection =
    regeneration !== null ? regenerationFactsSection(regeneration) : moveSection(input.move);
  const sections = [
    campaignSection(input.campaign),
    carriedEventsSection(events),
    moveOrRegenerationSection,
    recapsSection(view.recaps),
    recentTurnsSection(view.recentTurns),
    snapshotRecordsSection(input.snapshot, view.inactiveNpcMode),
    resolutionSection,
    trySection,
    instruction,
  ].filter((entry) => entry.length > 0);
  return [systemMessage(), { role: "user", content: sections.join("\n\n") }];
}

function messagesCharacters(messages: readonly PromptMessage[]): number {
  return messages.reduce((total, message) => total + message.content.length, 0);
}

export function buildActMessages(input: ActPromptInput): PromptMessage[] {
  return renderActMessages(input, {
    recaps: sortRecaps(input.pathRecaps),
    recentTurns: sortRecentTurns(input.recentTurns),
    inactiveNpcMode: "full",
  });
}

interface ActRepairExtra {
  previousOutput: string;
  formatErrors: ValidationIssue[];
}

function fitActPrompt(
  input: ActPromptInput,
  maxCharacters: number,
  repair?: ActRepairExtra,
): ActPromptFitResult {
  const recaps = sortRecaps(input.pathRecaps);
  const recentTurns = sortRecentTurns(input.recentTurns);
  const cut: ActPromptCut = {
    recapsDropped: 0,
    recentTurnsDropped: 0,
    inactiveNpcsStubbed: 0,
    inactiveNpcsRemoved: 0,
  };
  let inactiveNpcMode: InactiveNpcMode = "full";
  const inactiveNpcCount = input.snapshot.npcs.filter((entry) => entry.status !== "active").length;
  const build = () => {
    const base = renderActMessages(input, {
      recaps: recaps.slice(cut.recapsDropped),
      recentTurns: recentTurns.slice(cut.recentTurnsDropped),
      inactiveNpcMode,
    });
    return repair ? [...base, repairTurn(input.campaign, repair.previousOutput, repair.formatErrors)] : base;
  };
  let messages = build();
  let characters = messagesCharacters(messages);

  while (characters > maxCharacters && cut.recapsDropped < recaps.length) {
    cut.recapsDropped += 1;
    messages = build();
    characters = messagesCharacters(messages);
  }
  while (characters > maxCharacters && cut.recentTurnsDropped < recentTurns.length) {
    cut.recentTurnsDropped += 1;
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > maxCharacters && inactiveNpcMode === "full" && inactiveNpcCount > 0) {
    inactiveNpcMode = "stub";
    cut.inactiveNpcsStubbed = inactiveNpcCount;
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > maxCharacters && inactiveNpcMode === "stub" && inactiveNpcCount > 0) {
    inactiveNpcMode = "omit";
    cut.inactiveNpcsRemoved = inactiveNpcCount;
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > maxCharacters) {
    return {
      ok: false,
      code: "prompt_capacity",
      characters,
      maxCharacters,
      cut,
    };
  }
  return { ok: true, messages, characters, cut };
}

// Cut order: older recaps first (oldest first), then the recent-turn window
// (oldest first), then inactive NPC detail. Contract, schema, campaign setup,
// current action, scene, and active records are never cut. If the prompt still
// does not fit, the caller receives a prompt_capacity failure.
export function fitActMessages(input: ActPromptInput, maxCharacters: number): ActPromptFitResult {
  return fitActPrompt(input, maxCharacters);
}

// Fits the repair prompt with the same cut order and the same never-cut
// guarantees, including the repair message and previous output in the budget.
export function fitActRepairMessages(
  input: ActPromptInput,
  options: { maxCharacters: number; previousOutput: string; formatErrors: ValidationIssue[] },
): ActPromptFitResult {
  return fitActPrompt(input, options.maxCharacters, {
    previousOutput: options.previousOutput,
    formatErrors: options.formatErrors,
  });
}

export function buildActRepairMessages(
  input: ActPromptInput & { previousOutput: string; formatErrors: ValidationIssue[] },
): PromptMessage[] {
  const base = buildActMessages(input);
  return [...base, repairTurn(input.campaign, input.previousOutput, input.formatErrors)];
}
