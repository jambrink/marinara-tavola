import type { Campaign } from "./campaign.ts";
import type { ValidationIssue } from "./issues.ts";
import type { ProbeAction } from "./probe.ts";
import { PLAYER_REF, PROOF_SCENE, type ProbeMode } from "./proof-scene.ts";

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const GM_CONTRACT_TEXT = [
  "You are the Game Master for a tabletop campaign.",
  "Return one JSON object only. Do not add markdown fences or text outside the JSON object.",
  "Write the story beats for the player action. Keep every field inside its stated limits.",
  "Refer to an existing record by its short id from Current records, such as npc:1, quest:1, pressure:1, or fact:1.",
  `Refer to the player with the token ${PLAYER_REF} in a fact about value or in scene present.`,
  "Use response-local references new:npc:0, new:quest:0, or new:pressure:0 for records created in the same response.",
  "Pressure creation is allowed in the opening response only.",
  "Only the listed fields are allowed. Unknown fields are rejected.",
  "Never supply persistent record ids, dice results, clocks, cadences, or seeds.",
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
  '      { "op": "create", "ref": "new:quest:0", "title": string, "kind": "main|side|personal", "objective": string, "stakes"?: string, "giver"?: "npc id", "involved"?: ["npc id"] },',
  '      { "op": "update", "id": "quest id", "changes": { "title"?: string, "objective"?: string, "stakes"?: string, "status"?: "offered|active|resolved|failed|abandoned" } }',
  "    ],",
  '    "facts": [ { "op": "add", "text": string, "kind"?: "promise|debt|injury|condition|possession|revelation|other", "about"?: "record id or player" } ],',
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
].join("\n");

export const PROBE_ACTION_INSTRUCTION =
  "The player acts now. Write the next beats and the structured changes for this action.";

function campaignSection(campaign: Campaign): string {
  return [
    "Campaign setup:",
    `Title: ${campaign.title}`,
    `Premise: ${campaign.premise}`,
    `Tone: ${campaign.tone}`,
    `Player: ${campaign.playerName}`,
    `Player description: ${campaign.playerDescription || "(none)"}`,
  ].join("\n");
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

export function buildProbeMessages(
  campaign: Campaign,
  action: ProbeAction,
  options: { mode?: ProbeMode } = {},
): PromptMessage[] {
  const mode = options.mode ?? "opening";
  return [
    { role: "system", content: GM_CONTRACT_TEXT },
    { role: "system", content: RESPONSE_SCHEMA_TEXT },
    {
      role: "user",
      content: `${campaignSection(campaign)}\n\n${currentRecordsSection(mode)}\n\n${actionSection(action)}\n\n${PROBE_ACTION_INSTRUCTION}`,
    },
  ];
}

export const REPAIR_INSTRUCTION =
  "Your previous reply did not match the required JSON shape. Return the corrected JSON object only. Do not add prose or fences.";

export function buildRepairMessages(input: {
  campaign: Campaign;
  action: ProbeAction;
  previousOutput: string;
  formatErrors: ValidationIssue[];
  mode?: ProbeMode;
}): PromptMessage[] {
  const mode = input.mode ?? "opening";
  const errorLines = input.formatErrors
    .slice(0, 20)
    .map((entry) => `- ${entry.path || "(root)"}: ${entry.code}`)
    .join("\n");
  const previous = input.previousOutput.slice(0, 12000);
  return [
    { role: "system", content: GM_CONTRACT_TEXT },
    { role: "system", content: RESPONSE_SCHEMA_TEXT },
    {
      role: "user",
      content: `${campaignSection(input.campaign)}\n\n${currentRecordsSection(mode)}\n\n${actionSection(input.action)}\n\n${PROBE_ACTION_INSTRUCTION}`,
    },
    {
      role: "user",
      content: `${REPAIR_INSTRUCTION}\n\nFormat errors:\n${errorLines || "- (root): invalid"}\n\nPrevious reply:\n${previous}`,
    },
  ];
}

export function formatErrorsSummary(errors: ValidationIssue[]): string {
  return errors.map((entry) => `${entry.path || "(root)"}:${entry.code}`).join(",");
}
