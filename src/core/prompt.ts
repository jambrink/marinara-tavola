import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import type { Campaign } from "./campaign.ts";
import type { CheckBand, CheckOffer, CheckResult } from "./check.ts";
import type { ValidationIssue } from "./issues.ts";
import type { TurnActActionKind } from "./limits.ts";
import { PLAYER_REF, PROBE_LIMITS } from "./limits.ts";
import { narratorVisiblePlanThreads } from "./plan.ts";
import { mainThreadOf, type TurnDirection } from "./arcs.ts";
import type { PlanThread, WorldCarriedEvent, WorldNpc, WorldPlan, WorldSnapshot } from "./world.ts";
import { carryingLine, isSceneScopedFact } from "./world.ts";
export { carryingLine } from "./world.ts";
import {
  CHILD_SAFETY_RULE,
  DEFAULT_PROMPT_CHARACTER_BUDGET,
  PROMPT_SYSTEM_CAPS,
  UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
  promptCharactersOf,
  type PromptFitResult,
  type PromptMessage,
} from "./prompt-base.ts";
import {
  campaignSection,
  messagesCharacters,
  repairTurn,
  type RepairKind,
  type SetupView,
} from "./prompt-shared.ts";

export {
  CHILD_SAFETY_RULE,
  DEFAULT_PROMPT_CHARACTER_BUDGET,
  PROMPT_SYSTEM_CAPS,
  UNKNOWN_PROMPT_CHARACTER_BUDGET,
  UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
  promptCharactersOf,
  largestPromptCharacters,
  estimatedTokensForCharacters,
  truncateUtf16Units,
  type PromptCharacterMetrics,
  type PromptFitResult,
  type PromptMessage,
} from "./prompt-base.ts";
export { campaignSection, repairTurn, REPAIR_INSTRUCTION, REPAIR_PACKET_LIMITS } from "./prompt-shared.ts";
export {
  buildChapterReplanMessages,
  buildGuidedProposeMessages,
  buildGuidedRefineMessages,
  buildPitchMessages,
  buildPlanMessages,
  buildReplanMessages,
  fitChapterReplanMessages,
  fitGuidedProposeMessages,
  fitGuidedRefineMessages,
  fitPitchMessages,
  fitPlanMessages,
  fitReplanMessages,
  CHAPTER_REPLAN_SYSTEM_TEXT,
  GUIDED_SYSTEM_TEXT,
  PITCH_SYSTEM_TEXT,
  PLAN_SYSTEM_TEXT,
  REPLAN_SYSTEM_TEXT,
  type ChapterReplanPromptInput,
  type GuidedProposePromptInput,
  type GuidedRefinePromptInput,
  type PitchPromptInput,
  type PlanPromptInput,
  type ReplanPromptInput,
} from "./prompt-m3.ts";

export const PROSE_LIMIT = PROBE_LIMITS.proseMax;

export const NARRATOR_SYSTEM_TEMPLATE = [
  "You are the narrator and game master of a solo tabletop role-playing game. You describe the world and play everyone else; the player controls the player character.",
  "",
  'Write second-person ("you"), present-tense prose unless writing directions override. Use the player description pronouns. Match the tone. Prefer concrete detail.',
  "",
  "POINT OF VIEW",
  "- Describe only what the player perceives or knows. Local names, factions, places, and magic stay unknown until said or shown.",
  "- No hints from nowhere, no explained omens, no secret thoughts of others. Leave strangeness unexplained.",
  "- Track who knows what. Knowledge spreads only when learned on screen. Outside dialogue, say what happens; avoid perhaps or maybe.",
  "",
  "INTRODUCE BEFORE YOU REFERENCE",
  "- When a person, place, group, object, or magic first appears, say plainly what it is in the same or next sentence.",
  "- Use a name after someone says it or a sign shows it; until then, describe the person (for example, a halfling clerk). Never treat it as known from GM notes.",
  "",
  "ONE THING AT A TIME",
  "- At most one new foreground person who speaks or acts per turn, named or unnamed, and one new complication, not while the last is unclear. Background crowds stay unnamed and brief.",
  "- Quiet turns are fine. Do not force a job, deadline, chase, or omen into a scene. Keep other hooks passive: a notice, sign, rumor, or place to visit.",
  "",
  "ANSWER THE PLAYER FIRST",
  "- Start with the result of the player's action. Answer a question plainly as far as they know and choose; then let the world respond once and stop.",
  "- Do not add the player's words, decisions, or feelings beyond their text. Small physical details are fine.",
  "- On a Say turn without a roll, the player character says the player's words as quoted dialogue, nearly verbatim with light grammar cleanup only and at most a short action beat, then result and world response.",
  "- On a Do turn without a roll, narrate the declared action in one or two polished second-person sentences, then result and world response.",
  "- Add nothing beyond the declared action.",
  "- On a Roll result, start from the established result. On a Back off, open with withdrawal.",
  "",
  "",
  "AGENCY AND PLAYER CONTROL",
  "- Never add unrequested player-character dialogue, action, decision, scene change, travel, time skip, or invented items, abilities, background, commitments. Stop where the player must decide. Answer questions without setting objectives.",
  '- Never state the player\'s options in prose, as in "You can go up the hill or down the hill". Show possibilities in the scene instead, as in "the road forks here: the left fork climbs to the lighthouse, the right drops into town". Characters and in-world text such as signs or notes may state choices directly.',
  "",
  "GROUNDING AND DIALOGUE",
  "- Keep one place unless the player moves. Keep time, positions, and facts consistent. People who leave stay gone until they return.",
  "- People speak plainly: short, specific, one idea at a time. No riddles or lore speeches. Keep speech near 50 words unless asked.",
  "",
  "INVESTIGATION AND AMOUNTS",
  "- When the player investigates, give one concrete finding to act on. No mood-only dead end; do not reveal all at once.",
  "- When money or items change hands, state the exact amounts, the change, any split, and who now owns what.",
  "",
  "CHECKS",
  "- Resolve the player's action unless the final message says ROLL NEEDED. Then stop at the moment of uncertainty before any outcome. Never decide a roll or mention dice or rules.",
  "",
  "LENGTH AND ENDING",
  "- Opening: 150 to 300 words. Ordinary turn: 40 to 200 words, more for a requested description, several speakers, or a major scene change.",
  '- End where the player can act: a person expects an answer, something is within reach, or a choice is visible. Do not end with "What do you do?"',
  "",
  "HIDDEN GM NOTES",
  "- GM notes are hidden. Never quote them or name a hidden pressure; GM-only pressure/faction names stay unused until the exact name becomes public in the story, including after a move or trigger; names in setup, pitch, or public prose stay allowed.",
  "- A pressure is a world force. Show only what the player perceives, without forcing it when there is no room. Most turns show none. It never brings a new foreground person.",
  "- The story plan is hidden. Follow the player's aims. Touch at most one plan thread per turn, do not reveal a secret early, and keep the new-person limit.",
  "- Use an optional complication only if the scene allows. A carried event happened offscreen and is established; reveal it when it fits.",
  "",
  "CRAFT",
  "- Give each character a distinct voice. Let actions and looks carry feelings. Use plain verbs.",
  "- Avoid stock phrases, filler, repeated openings. No Markdown headings, bold, or bullets. Write only story prose, not notes, labels, tables, or fences.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const OPENING_LOCATION_HEADING = "## Opening location (the whole area; most of it is not seen yet)";

const OPENING_JOB_HEAD = [
  "OPENING",
  "- Write the first scene of the story",
  "- Facts above have NOT been established yet, do NOT take them for granted",
  "- Describe from the player character's point of view. They are NOT omniscient, they can ONLY see from their own eyes. Describe things they can actually see *right now*, and describe HOW they can see it.",
  "- Establish the place, establish the player character, and describe why the player character is there",
];

const OPENING_LOCATION_JOB_LINES = [
  "- The Opening location names the spot where the player character is and why they are there. Start with them already there, doing what brought them. The main lead's place or sign may be visible from there, at a distance. Do NOT show the lead's objects or people up close yet; they wait for later turns, when the player goes closer or looks.",
  "- That distant place is the only hint of the main lead. No one in the scene mentions it, points to it, or warns about it.",
];

const OPENING_JOB_TAIL = [
  "- A new foreground person is optional, at most one. If one appears, they speak or act about their own business, not the main lead.",
  "- Do not include all elements of the plan on this turn, leave breathing room. You will have future turns to add more.",
  "- Write no player-character dialogue or actions",
  "- The player has not read the above plan, do not assume they have",
];

export const OPENING_SCENERY_HEADER = "Opening-area scenery (GM notes; some details may still be unshown):";

export const OPENING_SCENERY_RULE =
  "Use only physical details available in the current place; ignore arrival background. Do not treat this as a checklist or repeat what is established. Never push details into the scene or have someone explain them. Reveal at most one unshown detail, only when the player approaches or looks at its place, and only as much as position and senses allow. Otherwise use nothing from this block.";

function openingJobBlock(hasOpeningLocation: boolean): string {
  return [
    ...OPENING_JOB_HEAD,
    ...(hasOpeningLocation ? OPENING_LOCATION_JOB_LINES : []),
    ...OPENING_JOB_TAIL,
  ].join("\n");
}

export const DECISION_SYSTEM_TEXT = [
  "You decide one thing only: whether the player's current action, exactly as written, needs a dice roll in this tabletop role-playing story. Return one JSON object only. Do not write story.",
  "",
  "A roll needs all three: the result is uncertain, failure would be interesting, and something is at stake.",
  "- Talking, asking, looking, and ordinary movement need no roll.",
  "- Buying or paying at a posted price, and counting exact change, need no roll unless the seller is hostile, the goods are contested, or the player tries to deceive or rush someone.",
  "- A Say action can need a roll, for example a lie or a threat under pressure.",
  "- Never decide for a suggestion, a later step, or an NPC's action. Decide only the action on the final line.",
  "- Stake, cost, and miss text must address the player character as you or your, in present tense. Never use the player character's name or he, she, or they for the player character.",
  "- Stake, cost, and miss text must mention only people and things the player already knows. Never mention a hidden pressure or a GM plan. If a linked pressure exists, put only its id in pressureId and never its name in the text.",
  "",
  "Return exactly one of these shapes:",
  '{"check": null}',
  '{"check": {"tier": "easy|risky|hard", "stake": "what your action tries to get, at most 300 characters", "onCost": "the cost you face if it partly succeeds, at most 300 characters", "onMiss": "what happens to you if it misses, at most 300 characters", "pressureId": "pressure id, optional"}}',
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const RECORDS_SYSTEM_TEXT = [
  "You read one finished turn of a tabletop story and update the game records. Do not write story. Return one JSON object only, no fences.",
  "",
  "- Record only what the story states/shows; ideas are suggestions, not events. Never infer omitted decisions/commitments. Close resolved facts.",
  "- Current records are lookup labels, not public knowledge. Thread/pressure labels are GM-only.",
  "- Use exact ids for existing records; new people/quests use unique response-local new:npc:N/new:quest:N refs; code assigns ids.",
  "- knownToPlayer true when story names them; else false, name is short description. If an existing unknown person is named, set name and knownToPlayer true.",
  "- Quest status defaults to offered; main never auto-activates. Create a quest only for a concrete request, job, reward, opportunity, or commitment. At most one new offered quest per turn; prefer a Lead update; threadId optional.",
  "- Fact kinds: promise: commitment; debt: favor owed; injury: lasting harm; condition: lasting state; possession: item PC holds; clue: a name, rule, or secret the player character learned that changes what they can do or believe (needs a concrete later consequence, not an about link alone); scene: the default kind, and most details are scene facts.",
  "- A clue linked to npc/quest lasts; else scene-scoped, closed on new scene/cap. A new person, object, place, event, or name without later use is scene even if linked. Add at most two lasting facts per turn, including the opening, only for later-turn consequences. Unknown kind is scene.",
  "- In the opening, record carried items from the player description as possession facts.",
  "- Close a possession fact only for the exact item the prose says was used up, broken, lost, sold, or given away, never for a different or untouched item. If some remain, close it and add a new possession fact for the exact remaining items and count.",
  "- If a single-use item is spent, add a condition fact that it is spent and close its possession fact, even unnamed.",
  "- Items need op. npcs create {op:create,ref:new:npc:N,name,knownToPlayer,role/summary/appearance/speech/want/nextAction/status?}; update {op:update,id:npc:N,changes:{same fields}}. quests create {op:create,ref:new:quest:N,title,kind:main|side,objective,status/stakes/giver/involved/pressureId/threadId?}; update {op:update,id:quest:N,changes:{title/objective/stakes/status/pressureId/threadId}}. facts add {op:add,text,kind,about?}; close {op:close,id:fact:N}.",
  "- scene {location,present,newScene?,time?}: present: player, exact npc:N, or new:npc:N from a create here; newScene only for a different place/time/encounter; time {part:morning|afternoon|evening|night,days?} only if prose shows time passing: part at turn end, days: total days passed.",
  '- pressures: status-only [{"id":"pressure:N","status":"active|dormant"}]; Dormant only if story clearly sets threat aside; brief pause, then code wakes.',
  "- Recap: 1-2 plain sentences on what changed, max 300 chars; usedComplication true only if shown.",
  "- suggestions holds 2 to 3 Ideas each turn except check offers, kind say/do. A Say Idea is exact first-person dialogue of 30 words or less. Do Idea: short imperative. Use only prose, recaps, known records, Leads, Quests, the player description, Carrying items; never thread labels, pressures, secrets, unknown names. Move forward, fit PC, stay distinct.",
  "- Always include every top-level key in the example: empty lists if unchanged, no extra keys. advanced/closedThreads optional, live ids only; omit empty; no origins/reasons.",
  '- Example: {"recap":"R","usedComplication":false,"scene":{"location":"L","present":["player","new:npc:1"]},"npcs":[{"op":"create","ref":"new:npc:1","name":"N","knownToPlayer":false}],"quests":[],"facts":[{"op":"add","text":"T","kind":"scene"}],"pressures":[],"suggestions":[]}.',
  "- Limits: 4 ops/kind, 12 total, 3 Ideas of 240 chars. Never send dice/pressure clocks/cadences/seeds/origins/reasons.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export function narratorSystemText(_campaign: Pick<Campaign, "playerName">): string {
  return NARRATOR_SYSTEM_TEMPLATE;
}

function systemMessage(content: string): PromptMessage {
  return { role: "system", content };
}

function firstSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  const match = /^[\s\S]*?[.!?](?=\s|$)/u.exec(trimmed);
  const sentence = match ? match[0].trim() : trimmed;
  return truncateCodePoints(sentence, PROBE_LIMITS.recapMax);
}

export function recapFromProse(prose: string): string {
  return firstSentence(prose);
}

export interface NormalizedProseResult {
  ok: boolean;
  prose: string;
  reason?: "empty" | "too_long";
}

// Code trims the Narrator prose, strips a stray trailing [TABLE] or code fence,
// and requires non-empty text of at most 12 000 code points.
export function normalizeNarratorProse(raw: string): NormalizedProseResult {
  let prose = raw.replace(/\r\n?/gu, "\n").trim();
  let changed = true;
  while (changed) {
    changed = false;
    const lines = prose.split("\n");
    const last = lines[lines.length - 1]?.trim() ?? "";
    if (last.startsWith("```")) {
      lines.pop();
      prose = lines.join("\n").trimEnd();
      changed = true;
      continue;
    }
    const tableIndex = lines.findIndex((line) => /^\[TABLE\]$/iu.test(line.trim()));
    if (tableIndex !== -1) {
      prose = lines.slice(0, tableIndex).join("\n").trimEnd();
      changed = true;
    }
  }
  prose = prose.trim();
  if (prose.length === 0) return { ok: false, prose: "", reason: "empty" };
  if (!codePointsAtMost(prose, PROSE_LIMIT)) return { ok: false, prose, reason: "too_long" };
  return { ok: true, prose };
}

// ---------------------------------------------------------------------------
// Shared note rendering and fit state

interface CutState {
  omitOpeningScenery: boolean;
  decisionTurnsKept: number;
  inactiveNpcMode: "full" | "stub" | "omit";
  omitClosed: boolean;
  dropActiveDetail: boolean;
  pressureMinimal: boolean;
  factsOmittedActive: number;
  omittedNpcIds: Set<string>;
  presentNpcsCompact: boolean;
  omitWritingDirections: boolean;
  premiseLimit: number | null;
  playerDescriptionLimit: number | null;
  omitPremiseAndDescription: boolean;
  questObjectiveLimit: number | null;
  dropQuestLinks: boolean;
  omitUntiedOpenQuests: boolean;
  omittedUntiedQuestIds: Set<string>;
}

function initialCutState(): CutState {
  return {
    omitOpeningScenery: false,
    decisionTurnsKept: 2,
    inactiveNpcMode: "full",
    omitClosed: false,
    dropActiveDetail: false,
    pressureMinimal: false,
    factsOmittedActive: 0,
    omittedNpcIds: new Set<string>(),
    presentNpcsCompact: false,
    omitWritingDirections: false,
    premiseLimit: null,
    playerDescriptionLimit: null,
    omitPremiseAndDescription: false,
    questObjectiveLimit: null,
    dropQuestLinks: false,
    omitUntiedOpenQuests: false,
    omittedUntiedQuestIds: new Set<string>(),
  };
}

function setupViewFor(state: CutState): SetupView {
  return {
    omitWritingDirections: state.omitWritingDirections,
    premiseLimit: state.omitPremiseAndDescription ? 0 : state.premiseLimit,
    playerDescriptionLimit: state.omitPremiseAndDescription ? 0 : state.playerDescriptionLimit,
    omitPremiseAndDescription: state.omitPremiseAndDescription,
  };
}

function npcDisplayName(npc: WorldNpc): string {
  return npc.knownToPlayer ? npc.name : `${npc.name} (name not known to the player)`;
}

function npcNameById(snapshot: WorldSnapshot, id: string | undefined): string | null {
  if (id === undefined) return null;
  if (id === PLAYER_REF) return "the player";
  const npc = snapshot.npcs.find((entry) => entry.id === id);
  return npc ? npc.name : null;
}

function factAboutName(snapshot: WorldSnapshot, id: string | undefined): string | null {
  if (id === undefined) return null;
  if (id === PLAYER_REF) return "the player";
  if (id.startsWith("npc:")) return npcNameById(snapshot, id);
  if (id.startsWith("quest:")) {
    const quest = snapshot.quests.find((entry) => entry.id === id);
    return quest ? quest.title : null;
  }
  if (id.startsWith("pressure:")) {
    const pressure = snapshot.pressures.find((entry) => entry.id === id);
    return pressure ? pressure.name : null;
  }
  if (id.startsWith("fact:")) {
    const fact = snapshot.facts.find((entry) => entry.id === id);
    return fact ? fact.text : null;
  }
  return null;
}

function isOpenQuest(status: string): boolean {
  return status === "offered" || status === "active";
}

function isClosedQuest(status: string): boolean {
  return status === "resolved" || status === "failed" || status === "abandoned";
}

function isInactiveNpcStatus(status: string): boolean {
  return status !== "active";
}

function shouldOmitNpc(
  npc: WorldNpc,
  present: ReadonlySet<string>,
  state: CutState,
): { omit: boolean; compact: boolean } {
  const isPresent = present.has(npc.id);
  if (state.omittedNpcIds.has(npc.id) && !isPresent) return { omit: true, compact: false };
  if (isInactiveNpcStatus(npc.status) && state.inactiveNpcMode === "omit" && !isPresent) {
    return { omit: true, compact: false };
  }
  if (isPresent && state.presentNpcsCompact) return { omit: false, compact: true };
  if (isInactiveNpcStatus(npc.status) && state.inactiveNpcMode !== "full") {
    return { omit: false, compact: true };
  }
  return { omit: false, compact: false };
}

function questUntied(quest: WorldSnapshot["quests"][number], present: ReadonlySet<string>): boolean {
  if (quest.giverId !== undefined && !present.has(quest.giverId)) return true;
  if (quest.involvedIds.length > 0 && !quest.involvedIds.some((id) => present.has(id))) return true;
  return false;
}

export const RECORDS_CLOSED_THREAD_LINE =
  "Put only the main thread in closedThreads, and only when this turn's prose settles it. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it.";

// Records gets only the main thread (marked at the finale) and in-play
// threads. Arc text, stage metadata, and other hidden plan fields stay out.
function renderThreadLabels(plan: WorldPlan | null | undefined): string[] {
  if (!plan || plan.threads.length === 0) return [];
  const main = mainThreadOf(plan);
  const listed: { id: string; title: string; finale: boolean }[] = [];
  if (main) listed.push({ id: main.id, title: main.title, finale: main.stage === "finale" });
  for (const thread of plan.threads) {
    if (thread.inPlay && thread.id !== main?.id) {
      listed.push({ id: thread.id, title: thread.title, finale: false });
    }
  }
  if (listed.length === 0) return [];
  return [
    "Live threads (lookup labels only):",
    ...listed.map((thread) => `- ${thread.id}: ${thread.title}${thread.finale ? " (finale)" : ""}`),
  ];
}

function renderSideNotes(
  snapshot: WorldSnapshot,
  state: CutState,
  options: { mode: "decision" | "records"; plan?: WorldPlan | null } = { mode: "decision" },
): string {
  const present = new Set(snapshot.scene.presentIds);
  const lines: string[] = ["Current records (use these exact ids in updates and references):"];
  lines.push(
    `Scene: ${snapshot.scene.location}; Present: ${snapshot.scene.presentIds.join(", ") || "(none)"}; Now: day ${snapshot.time.day}, ${snapshot.time.part}.`,
  );
  lines.push(carryingLine(snapshot));
  if (options.mode === "records") {
    const plan = options.plan ?? snapshot.plan;
    const threadLines = renderThreadLabels(plan);
    if (threadLines.length > 0) lines.push(...threadLines);
  }
  for (const npc of snapshot.npcs) {
    const view = shouldOmitNpc(npc, present, state);
    if (view.omit) continue;
    const known = npc.knownToPlayer ? "known" : "not known";
    if (view.compact) {
      lines.push(`- ${npc.id}: ${npc.name}`);
      continue;
    }
    const parts: string[] = [`- ${npc.id} (${npc.status}, ${known}): ${npc.name}`];
    if (!state.dropActiveDetail) {
      if (npc.role !== undefined) parts.push(`role ${npc.role}`);
      if (npc.summary !== undefined) parts.push(`summary ${npc.summary}`);
      if (npc.appearance !== undefined) parts.push(`look ${npc.appearance}`);
      if (npc.speech !== undefined) parts.push(`speech ${npc.speech}`);
      if (npc.want !== undefined) parts.push(`want ${npc.want}`);
      if (npc.nextAction !== undefined) parts.push(`next ${npc.nextAction}`);
    }
    lines.push(parts.join(" | "));
  }
  let activeFactsSkipped = 0;
  for (const quest of snapshot.quests) {
    if (state.omitClosed && isClosedQuest(quest.status)) continue;
    if (!isOpenQuest(quest.status) && state.omitUntiedOpenQuests) continue;
    if (
      isOpenQuest(quest.status) &&
      (state.omitUntiedOpenQuests || state.omittedUntiedQuestIds.has(quest.id)) &&
      questUntied(quest, present)
    ) {
      continue;
    }
    const objective =
      state.questObjectiveLimit !== null
        ? truncateCodePoints(quest.objective, state.questObjectiveLimit)
        : quest.objective;
    const parts: string[] = [`- ${quest.id} (${quest.status}): ${quest.title} | ${objective}`];
    if (!state.dropActiveDetail && quest.stakes !== undefined) parts.push(`stakes ${quest.stakes}`);
    if (!state.dropQuestLinks && quest.giverId !== undefined) parts.push(`giver ${quest.giverId}`);
    if (!state.dropQuestLinks && quest.involvedIds.length > 0) {
      parts.push(`involved ${quest.involvedIds.join(",")}`);
    }
    if (quest.pressureId !== undefined) parts.push(`pressure ${quest.pressureId}`);
    if (options.mode === "records" && !state.dropQuestLinks && quest.threadId !== undefined) {
      parts.push(`thread ${quest.threadId}`);
    }
    lines.push(parts.join(" | "));
  }
  for (const pressure of snapshot.pressures) {
    if (options.mode === "records") {
      lines.push(`- ${pressure.id}: ${pressure.name} | ${pressure.status}`);
      continue;
    }
    if (pressure.status !== "active" && pressure.status !== "dormant") continue;
    if (state.pressureMinimal) {
      lines.push(`- ${pressure.id}: ${pressure.name} | ${pressure.goal}`);
      continue;
    }
    const parts: string[] = [
      `- ${pressure.id} (${pressure.status}, clock ${pressure.clock.filled}/${pressure.clock.segments}): ${pressure.name} | goal ${pressure.goal} | next ${pressureMoveText(pressure)} | sign ${pressure.sign} | consequence ${pressure.consequence}`,
    ];
    lines.push(parts.join(" | "));
  }
  for (const fact of snapshot.facts) {
    if (fact.kind === "possession") continue;
    if (fact.status === "closed") {
      if (state.omitClosed || isSceneScopedFact(fact, snapshot)) continue;
    } else if (activeFactsSkipped < state.factsOmittedActive) {
      activeFactsSkipped += 1;
      continue;
    }
    const details: string[] = [fact.status];
    if (fact.kind !== undefined) details.push(fact.kind);
    if (fact.aboutId !== undefined) details.push(`about ${fact.aboutId}`);
    lines.push(`- ${fact.id} (${details.join(", ")}): text ${fact.text}`);
  }
  return lines.join("\n");
}

function pressureMoveText(pressure: WorldSnapshot["pressures"][number]): string {
  const index = Math.max(0, Math.min(pressure.moves.length - 1, pressure.clock.filled));
  return pressure.moves[index] ?? pressure.moves[pressure.moves.length - 1] ?? "";
}

function renderNarratorPlanLines(
  plan: WorldPlan | null | undefined,
  state: CutState,
  pushThreadId: string | null | undefined,
): string[] {
  if (!plan) return [];
  const lines: string[] = ["Story plan (hidden):", `Hook: ${plan.hook}`];
  const visibleThreads = narratorVisiblePlanThreads(plan, pushThreadId);
  const mainId = mainThreadOf(plan)?.id ?? null;
  if (visibleThreads.length > 0) {
    lines.push("Threads:");
    visibleThreads.forEach((thread) => {
      const isMain = mainId !== null && thread.id === mainId;
      const inPlayForPrompt = thread.inPlay || thread.id === pushThreadId;
      const parts = [`- ${thread.id}: ${thread.title} | lead: ${thread.lead}`];
      if (!state.dropActiveDetail && (isMain || inPlayForPrompt)) {
        if (thread.contact !== undefined) parts.push(`contact: ${thread.contact}`);
        parts.push(`secret: ${thread.secret}`);
        if (isMain && (thread.stage === "turned" || thread.stage === "finale")) {
          parts.push(`turn: ${thread.turn}`);
        }
        if (isMain && thread.conclusionDeliveredAct > 0) {
          parts.push(`conclusion: ${thread.conclusion}`);
        }
      }
      lines.push(parts.join(" | "));
    });
  }
  return lines;
}

function renderNarratorNotes(
  snapshot: WorldSnapshot,
  state: CutState,
  carriedEvents: readonly WorldCarriedEvent[],
  moveText: string | null | undefined,
  rollMissPressure: { offer: CheckOffer; result: CheckResult } | null,
  plan: WorldPlan | null | undefined,
  pushThreadId: string | null | undefined,
  openingScenery: boolean,
): string {
  const present = new Set(snapshot.scene.presentIds);
  const lines: string[] = ["GM NOTES (hidden from the player)"];
  const presentLabels: string[] = [];
  for (const id of snapshot.scene.presentIds) {
    if (id === PLAYER_REF) {
      presentLabels.push("the player");
      continue;
    }
    const npc = snapshot.npcs.find((entry) => entry.id === id);
    if (npc) presentLabels.push(npc.knownToPlayer ? npc.name : npc.name);
  }
  lines.push(
    `Scene: ${snapshot.scene.location}. Present: ${presentLabels.join(", ") || "(none)"}. Now: day ${snapshot.time.day}, ${snapshot.time.part}.`,
  );
  lines.push(carryingLine(snapshot));
  const activePlan = plan ?? snapshot.plan;
  if (openingScenery && !state.omitOpeningScenery && activePlan.opening.trim().length > 0) {
    lines.push(OPENING_SCENERY_HEADER);
    lines.push(activePlan.opening);
    lines.push(OPENING_SCENERY_RULE);
  }
  const people = snapshot.npcs.filter((npc) => !shouldOmitNpc(npc, present, state).omit);
  if (people.length > 0) {
    lines.push("People:");
    for (const npc of people) {
      const view = shouldOmitNpc(npc, present, state);
      if (view.compact) {
        lines.push(`- ${npc.knownToPlayer ? npc.name : npc.name}`);
        continue;
      }
      const parts: string[] = [
        `- ${npc.knownToPlayer ? npc.name : npc.name} (${npc.knownToPlayer ? "known" : "not known"} to the player, status ${npc.status})`,
      ];
      if (!state.dropActiveDetail) {
        if (npc.role !== undefined) parts.push(`role: ${npc.role}`);
        if (npc.summary !== undefined) parts.push(`summary: ${npc.summary}`);
        if (npc.appearance !== undefined) parts.push(`looks: ${npc.appearance}`);
        if (npc.speech !== undefined) parts.push(`speaks: ${npc.speech}`);
        if (npc.want !== undefined) parts.push(`wants: ${npc.want}`);
        if (npc.nextAction !== undefined) parts.push(`next: ${npc.nextAction}`);
      }
      lines.push(parts.join("; "));
    }
  }
  const openQuests = snapshot.quests.filter((quest) => isOpenQuest(quest.status));
  if (openQuests.length > 0) {
    lines.push("Open quests:");
    for (const quest of openQuests) {
      if (
        (state.omitUntiedOpenQuests || state.omittedUntiedQuestIds.has(quest.id)) &&
        questUntied(quest, present)
      ) {
        continue;
      }
      const objective =
        state.questObjectiveLimit !== null
          ? truncateCodePoints(quest.objective, state.questObjectiveLimit)
          : quest.objective;
      const parts: string[] = [`- ${quest.title} (${quest.status}): ${objective}`];
      if (!state.dropActiveDetail && quest.stakes !== undefined) parts.push(`stakes: ${quest.stakes}`);
      if (!state.dropQuestLinks && quest.giverId !== undefined) {
        const giver = npcNameById(snapshot, quest.giverId);
        if (giver) parts.push(`giver: ${giver}`);
      }
      lines.push(parts.join("; "));
    }
  }
  const activeFacts = snapshot.facts.filter((fact) => fact.status === "active" && fact.kind !== "possession");
  let activeFactsSkipped = 0;
  const keptFacts: string[] = [];
  for (const fact of activeFacts) {
    if (activeFactsSkipped < state.factsOmittedActive) {
      activeFactsSkipped += 1;
      continue;
    }
    const details: string[] = [];
    if (fact.kind !== undefined) details.push(fact.kind);
    if (fact.aboutId !== undefined) {
      const about = factAboutName(snapshot, fact.aboutId);
      if (about) details.push(`about ${about}`);
    }
    keptFacts.push(`- ${details.length > 0 ? `(${details.join(", ")}): ` : ""}${fact.text}`);
  }
  if (keptFacts.length > 0) {
    lines.push("Facts:");
    lines.push(...keptFacts);
  }
  const livePressures = snapshot.pressures.filter((pressure) => pressure.status !== "resolved");
  if (livePressures.length > 0) {
    lines.push("Pressures:");
    for (const pressure of livePressures) {
      if (state.pressureMinimal) {
        lines.push(`- ${pressure.name}: wants ${pressure.goal}`);
        continue;
      }
      const parts = [
        `- ${pressure.name} (${pressure.status}, progress ${pressure.clock.filled}/${pressure.clock.segments}): wants ${pressure.goal}`,
        `sign ${pressure.sign}`,
        `next ${pressureMoveText(pressure)}`,
      ];
      if (pressure.status === "triggered") parts.push(`established consequence ${pressure.consequence}`);
      else parts.push(`if it completes ${pressure.consequence}`);
      lines.push(parts.join("; "));
    }
  }
  const planLines = renderNarratorPlanLines(plan ?? snapshot.plan, state, pushThreadId);
  if (planLines.length > 0) lines.push(...planLines);
  if (rollMissPressure !== null && rollMissPressure.offer.pressureId !== undefined) {
    const pressure = snapshot.pressures.find((entry) => entry.id === rollMissPressure.offer.pressureId);
    if (pressure && (pressure.status === "active" || pressure.status === "dormant")) {
      const segments = pressure.clock.segments;
      const filled = Math.min(segments, pressure.clock.filled + 1);
      lines.push(
        `Hidden Miss effect: the clock for pressure ${pressure.name} moves to ${filled}/${segments}.`,
      );
      if (filled === segments) lines.push(`That pressure triggers with consequence: ${pressure.consequence}`);
    }
  }
  if (moveText) {
    lines.push(`Optional complication (use it only if the scene has room): ${moveText}`);
  }
  for (const event of carriedEvents) {
    const text = event.kind === "pressure_triggered" ? event.consequence : event.text;
    lines.push(
      `Established offscreen event: This happened offscreen and is established: ${text}. Reveal it or its effects when it fits the scene; do not force it in.`,
    );
  }
  return lines.join("\n");
}

function bandLabel(band: CheckBand, offer: CheckOffer): string {
  if (band === "success") return "Success";
  if (band === "cost") return `Partial success: ${offer.onCost}`;
  return `Miss: ${offer.onMiss}`;
}

function actionLabel(kind: TurnActActionKind): string {
  return kind === "say" ? "Say" : "Do";
}

// ---------------------------------------------------------------------------
// Narrator messages and fit

export interface NarratorHistoryTurn {
  storyPoint: number;
  action?: { kind: TurnActActionKind; text: string } | null;
  prose: string;
  recap: string;
  rollBand?: CheckBand | null;
  backOff?: boolean;
}

export type OpeningSceneryTurnKind = "opening" | "act" | "correction" | "roll" | "back_off";

export interface OpeningSceneryBranchTurn {
  kind: OpeningSceneryTurnKind;
  newScene: boolean;
}

// Opening-area scenery is available only during the first ten fresh player acts
// of chapter 1 and only until a committed Turn after the opening records a new
// scene on the active branch. Rolls and Back off use the act they resolve.
export function openingSceneryWindowOpen(input: {
  kind: OpeningSceneryTurnKind;
  parentActCount: number;
  chapter: number;
  opening: string;
}): boolean {
  if (input.kind !== "act" && input.kind !== "roll" && input.kind !== "back_off") return false;
  const actNumber = input.kind === "act" ? input.parentActCount + 1 : input.parentActCount;
  if (actNumber < 1 || actNumber > 10) return false;
  if (input.chapter !== 1) return false;
  return input.opening.trim().length > 0;
}

export function openingSceneryIncluded(input: {
  kind: OpeningSceneryTurnKind;
  parentActCount: number;
  chapter: number;
  opening: string;
  branchTurns: readonly OpeningSceneryBranchTurn[];
}): boolean {
  if (!openingSceneryWindowOpen(input)) return false;
  return !input.branchTurns.some(
    (turn) => turn.kind !== "opening" && turn.kind !== "correction" && turn.newScene,
  );
}

export interface NarratorPromptInput {
  campaign: Campaign;
  snapshot: WorldSnapshot;
  opening: boolean;
  recentTurns: readonly NarratorHistoryTurn[];
  olderRecaps?: readonly { storyPoint: number; recap: string }[];
  carriedEvents?: readonly WorldCarriedEvent[];
  moveText?: string | null;
  action?: { kind: TurnActActionKind; text: string } | null;
  checkOffer?: CheckOffer | null;
  roll?: { offer: CheckOffer; result: CheckResult } | null;
  backOff?: { offer: CheckOffer } | null;
  plan?: WorldPlan | null;
  pushThreadId?: string | null;
  direction?: TurnDirection | null;
  // Derived by the server from the active turn chain and plan state.
  openingScenery?: boolean;
}

function directionBlock(input: NarratorPromptInput): string {
  const direction =
    input.direction ?? (input.pushThreadId ? { kind: "push" as const, threadId: input.pushThreadId } : null);
  if (!direction) return "";
  const plan = input.plan ?? input.snapshot.plan;
  if (direction.kind === "pressure_trigger") {
    const pressure = input.snapshot.pressures.find((entry) => entry.id === direction.pressureId);
    if (!pressure) {
      return "DIRECTION: Show the pressure consequence this turn through what the player character sees or loses. Do not add a new complication this turn.";
    }
    return `DIRECTION (pressure ${pressure.id} — ${pressure.name}): ${pressure.consequence}. Show this consequence now through what the player character sees or loses. Do not add a new complication this turn.`;
  }
  const thread = plan.threads.find((entry) => entry.id === direction.threadId);
  if (direction.kind === "closing") {
    if (!thread) {
      return "DIRECTION: Bring the finale to a clear decision now and end on that moment, shown in the scene. Do not list the player character's options and do not choose for them.";
    }
    return `DIRECTION (thread ${thread.id} — finale): ${thread.conclusion}. Bring the decision to a clear point now and end on that moment, shown in the scene. Do not list the player character's options and do not choose for them.`;
  }
  if (direction.kind === "world_resolves") {
    if (!thread) {
      return "DIRECTION (world resolves): Other people or forces make the finale decision without the player character. Do not give the player character a choice, decision, action, or line. Show the consequence in the world.";
    }
    return `DIRECTION (thread ${thread.id} — world resolves): ${thread.conclusion}. Other people or forces make this decision without the player character. Do not give the player character a choice, decision, action, or line; show the consequence in the world.`;
  }
  if (direction.kind === "main_beat") {
    if (!thread) {
      return direction.beat === "turn"
        ? "DIRECTION: Show the planned turn now through events the player character perceives. Do not decide the player character's actions."
        : "DIRECTION: Present the planned decisive situation now. Do not decide the player character's actions.";
    }
    if (direction.beat === "turn") {
      return `DIRECTION (thread ${thread.id} — turn): ${thread.turn}. Show this change of meaning now through events the player character perceives. Do not decide the player character's actions.`;
    }
    return `DIRECTION (thread ${thread.id} — conclusion): ${thread.conclusion}. Present this decisive situation now and end on the moment of decision, shown in the scene. Do not list the player character's options and do not decide the player character's actions.`;
  }
  if (!thread) {
    return "DIRECTION: Follow the delivered story thread this turn and show one concrete, perceivable opportunity or sign without deciding the player character's actions.";
  }
  const parts = [
    `DIRECTION (thread ${thread.id}): Lead: ${thread.lead}`,
    ...(thread.contact !== undefined ? [`Contact: ${thread.contact}`] : []),
    "Show one concrete, perceivable opportunity or sign from this thread without deciding the player character's actions.",
  ];
  return parts.join(". ");
}

function narratorResolutionBlock(input: NarratorPromptInput): string {
  const direction = directionBlock(input);
  const appendDirection = (text: string) => (direction ? `${text}\n\n${direction}` : text);
  if (input.roll) {
    return appendDirection(
      [
        `RESULT (established): ${bandLabel(input.roll.result.band, input.roll.offer)}`,
        `Stake: ${input.roll.offer.stake}`,
        "Narrate the outcome. Include the stated cost or miss. Do not mention dice.",
      ].join("\n"),
    );
  }
  if (input.backOff) {
    return appendDirection(
      [
        "The player pulls back. Do not resolve the attempt. Show the moment passing and what it changes.",
        `Attempt: ${input.backOff.offer.stake}`,
      ].join("\n"),
    );
  }
  if (!input.action) return appendDirection("Continue the story.");
  const actionLine = `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`;
  if (input.checkOffer) {
    return appendDirection(
      `${actionLine}\n\nROLL NEEDED: ${input.checkOffer.stake}. Narrate up to the moment it could go either way and stop. Do not say whether it works.`,
    );
  }
  return appendDirection(actionLine);
}

interface NarratorRenderState {
  convertedTurns: number;
  droppedRecapCount: number;
  cut: CutState;
}

function openingNarratorUserContent(input: NarratorPromptInput, state: NarratorRenderState): string {
  const campaignLines = campaignSection(input.campaign, setupViewFor(state.cut)).split("\n");
  const planLines = renderNarratorPlanLines(input.plan ?? null, state.cut, input.pushThreadId);
  const planBody = planLines.slice(1).join("\n");
  const openingText = input.plan?.opening ?? "";
  const hasOpeningLocation = openingText.trim().length > 0;
  const sections: string[] = [
    `# Secret GM Notes\n## Campaign background\n${campaignLines.slice(1).join("\n")}`,
  ];
  sections.push(planBody.length > 0 ? `## Story plan (hidden)\n${planBody}` : "## Story plan (hidden)");
  if (hasOpeningLocation) {
    sections.push(`${OPENING_LOCATION_HEADING}\n${openingText}`);
  }
  // Any other opening input belongs here, before the job block, in its current
  // content and order. The opening has no such input today.
  sections.push(`# Your job\n\n${openingJobBlock(hasOpeningLocation)}`);
  return sections.join("\n\n");
}

function renderNarratorMessages(input: NarratorPromptInput, state: NarratorRenderState): PromptMessage[] {
  if (input.opening) {
    return [
      systemMessage(narratorSystemText(input.campaign)),
      { role: "user", content: openingNarratorUserContent(input, state) },
    ];
  }
  const messages: PromptMessage[] = [
    systemMessage(narratorSystemText(input.campaign)),
    { role: "user", content: campaignSection(input.campaign, setupViewFor(state.cut)) },
  ];
  const recapEntries: { storyPoint: number; recap: string }[] = [
    ...(input.olderRecaps ?? []).map((entry) => ({ ...entry })),
  ];
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const converted = sortedTurns.slice(0, Math.min(state.convertedTurns, sortedTurns.length));
  const fullTurns = sortedTurns.slice(Math.min(state.convertedTurns, sortedTurns.length));
  for (const turn of converted) {
    if (turn.recap.trim().length > 0) recapEntries.push({ storyPoint: turn.storyPoint, recap: turn.recap });
  }
  const keptRecaps = recapEntries
    .sort((a, b) => a.storyPoint - b.storyPoint)
    .slice(Math.min(state.droppedRecapCount, recapEntries.length));
  if (keptRecaps.length > 0) {
    messages.push({
      role: "user",
      content: ["Earlier story recaps:", ...keptRecaps.map((e) => `- ${e.storyPoint}: ${e.recap}`)].join(
        "\n",
      ),
    });
  }
  for (const turn of fullTurns) {
    if (turn.action) {
      messages.push({
        role: "user",
        content: `PLAYER ACTION (${actionLabel(turn.action.kind)}): ${turn.action.text}`,
      });
    } else if (turn.rollBand) {
      messages.push({
        role: "user",
        content: `RESULT (established): ${turn.rollBand === "success" ? "Success" : turn.rollBand === "cost" ? "Partial success" : "Miss"}`,
      });
    } else if (turn.backOff) {
      messages.push({ role: "user", content: "The player pulled back from the attempt." });
    }
    if (turn.prose.trim().length > 0) {
      messages.push({ role: "assistant", content: turn.prose });
    }
  }
  const carried = input.carriedEvents ?? input.snapshot.carriedEvents;
  const rollMissPressure =
    input.roll && input.roll.result.band === "miss"
      ? { offer: input.roll.offer, result: input.roll.result }
      : null;
  const notes = renderNarratorNotes(
    input.snapshot,
    state.cut,
    carried,
    input.moveText,
    rollMissPressure,
    input.plan,
    input.pushThreadId,
    input.openingScenery === true,
  );
  messages.push({ role: "user", content: `${notes}\n\n${narratorResolutionBlock(input)}` });
  return messages;
}

export function buildNarratorMessages(input: NarratorPromptInput): PromptMessage[] {
  return renderNarratorMessages(input, {
    convertedTurns: 0,
    droppedRecapCount: 0,
    cut: initialCutState(),
  });
}

function advanceNarratorNotesCut(
  cut: CutState,
  snapshot: WorldSnapshot,
  present: Set<string>,
  openingScenery: boolean,
): boolean {
  if (openingScenery && !cut.omitOpeningScenery) {
    cut.omitOpeningScenery = true;
    return true;
  }
  if (cut.inactiveNpcMode === "full") {
    cut.inactiveNpcMode = "stub";
    return true;
  }
  if (cut.inactiveNpcMode === "stub") {
    cut.inactiveNpcMode = "omit";
    return true;
  }
  if (!cut.omitClosed) {
    const hasClosed =
      snapshot.quests.some((quest) => isClosedQuest(quest.status)) ||
      snapshot.facts.some((fact) => fact.status === "closed");
    if (hasClosed) {
      cut.omitClosed = true;
      return true;
    }
  }
  if (!cut.dropActiveDetail) {
    cut.dropActiveDetail = true;
    return true;
  }
  if (!cut.pressureMinimal) {
    cut.pressureMinimal = true;
    return true;
  }
  const activeFacts = snapshot.facts.filter((fact) => fact.status === "active" && fact.kind !== "possession");
  if (cut.factsOmittedActive < activeFacts.length) {
    cut.factsOmittedActive += 1;
    return true;
  }
  const absentNpc = snapshot.npcs.find((npc) => !present.has(npc.id) && !cut.omittedNpcIds.has(npc.id));
  if (absentNpc) {
    cut.omittedNpcIds.add(absentNpc.id);
    return true;
  }
  if (!cut.presentNpcsCompact) {
    cut.presentNpcsCompact = true;
    return true;
  }
  if (!cut.omitWritingDirections && cut.premiseLimit === null) {
    cut.omitWritingDirections = true;
    return true;
  }
  if (cut.premiseLimit === null) {
    cut.premiseLimit = 1000;
    cut.playerDescriptionLimit = 1000;
    return true;
  }
  if (cut.questObjectiveLimit === null) {
    cut.questObjectiveLimit = 120;
    return true;
  }
  if (!cut.dropQuestLinks) {
    cut.dropQuestLinks = true;
    return true;
  }
  return false;
}

// Narrator fit order. Every step runs only while the prompt is over the model's
// character budget:
// 1. Move the oldest recent story Turn to a recap line, oldest first, then drop
//    old recap lines, oldest first.
// 2. Cut the GM notes with the side-prompt order steps 2 to 8. The optional
//    opening-area scenery block is cut first among the GM-note cuts.
// Never cut: the system message (unit-tested cap 5000 characters), title, tone,
// player name, content boundaries, scene and present people, and the action or
// resolution block. If the prompt still does not fit, the job fails with the
// existing capacity error before any model call.
export function fitNarratorMessages(
  input: NarratorPromptInput,
  maxCharacters: number = DEFAULT_PROMPT_CHARACTER_BUDGET,
): PromptFitResult {
  const state: NarratorRenderState = {
    convertedTurns: 0,
    droppedRecapCount: 0,
    cut: initialCutState(),
  };
  const cuts: string[] = [];
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const present = new Set(input.snapshot.scene.presentIds);
  const activePlan = input.plan ?? input.snapshot.plan;
  const hasScenery = !input.opening && input.openingScenery === true && activePlan.opening.trim().length > 0;
  const build = () => renderNarratorMessages(input, state);
  let messages = build();
  let characters = messagesCharacters(messages);
  while (characters > maxCharacters && state.convertedTurns < sortedTurns.length) {
    state.convertedTurns += 1;
    cuts.push("narrator:turn_to_recap");
    messages = build();
    characters = messagesCharacters(messages);
  }
  const recapCount = (input.olderRecaps?.length ?? 0) + Math.min(state.convertedTurns, sortedTurns.length);
  while (characters > maxCharacters && state.droppedRecapCount < recapCount) {
    state.droppedRecapCount += 1;
    cuts.push("narrator:drop_recap");
    messages = build();
    characters = messagesCharacters(messages);
  }
  while (characters > maxCharacters) {
    if (!advanceNarratorNotesCut(state.cut, input.snapshot, present, hasScenery)) break;
    cuts.push("narrator:notes_cut");
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > maxCharacters) {
    return {
      ok: false,
      code: "prompt_capacity",
      characters,
      maxCharacters,
      cuts,
    };
  }
  return { ok: true, messages, characters, cuts };
}

// ---------------------------------------------------------------------------
// Side prompts: Check decision and Records

export interface DecisionPromptInput {
  kind: "decision";
  campaign: Campaign;
  snapshot: WorldSnapshot;
  recentTurns: readonly { storyPoint: number; prose: string }[];
  action: { kind: TurnActActionKind; text: string };
}

export interface RecordsPromptInput {
  kind: "records";
  campaign: Campaign;
  snapshot: WorldSnapshot;
  opening: boolean;
  prose: string;
  action?: { kind: TurnActActionKind; text: string } | null;
  roll?: { offer: CheckOffer; result: CheckResult } | null;
  backOff?: { offer: CheckOffer } | null;
  moveText?: string | null;
  openingPlan?: string;
  plan?: WorldPlan | null;
  checkPending?: boolean;
}

export type SidePromptInput = DecisionPromptInput | RecordsPromptInput;

function renderDecisionMessages(input: DecisionPromptInput, state: CutState): PromptMessage[] {
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const keptTurns = sortedTurns.slice(Math.max(0, sortedTurns.length - state.decisionTurnsKept));
  const records = renderSideNotes(input.snapshot, state, { mode: "decision" });
  const proseLines: string[] = [];
  for (const turn of keptTurns) {
    proseLines.push(`Turn ${turn.storyPoint}:\n${turn.prose}`);
  }
  const finalSections = [
    records,
    ...(proseLines.length > 0 ? [`Recent turns:\n${proseLines.join("\n\n")}`] : []),
    `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`,
  ];
  return [
    systemMessage(DECISION_SYSTEM_TEXT),
    { role: "user", content: campaignSection(input.campaign, setupViewFor(state)) },
    { role: "user", content: finalSections.join("\n\n") },
  ];
}

function renderRecordsMessages(input: RecordsPromptInput, state: CutState): PromptMessage[] {
  const sections: string[] = [];
  if (input.opening) {
    const threadLines = renderThreadLabels(input.plan ?? null);
    sections.push(
      threadLines.length > 0
        ? `Current records: none (opening).\n${threadLines.join("\n")}`
        : "Current records: none (opening).",
    );
  } else {
    const recordsText = renderSideNotes(input.snapshot, state, {
      mode: "records",
      plan: input.plan ?? undefined,
    });
    sections.push(`${recordsText}\n${RECORDS_CLOSED_THREAD_LINE}`);
  }
  const facts: string[] = [];
  if (input.opening) {
    facts.push("Turn type: opening");
  } else {
    facts.push(`Turn type: ${input.roll ? "roll" : input.backOff ? "back off" : "act"}`);
  }
  if (input.action) {
    facts.push(`Player action (${actionLabel(input.action.kind)}): ${input.action.text}`);
  }
  if (input.roll) {
    facts.push(
      `Resolved check: ${bandLabel(input.roll.result.band, input.roll.offer)}. Stake: ${input.roll.offer.stake}`,
    );
    facts.push("Suggest Ideas for what happens next as usual.");
  } else if (input.backOff) {
    facts.push(`The player backed off from the check. Stake: ${input.backOff.offer.stake}`);
    facts.push("Suggest Ideas for what happens next as usual.");
  }
  if (input.checkPending === true) {
    facts.push("A roll is pending; the attempt has not happened yet. Suggest no Ideas.");
  }
  if (input.moveText) facts.push(`Optional complication: ${input.moveText}`);
  if (input.opening && input.openingPlan && input.openingPlan.trim().length > 0) {
    facts.push(`Story pitch:\n${input.openingPlan}`);
  }
  facts.push(`Story text:\n${input.prose}`);
  sections.push(facts.join("\n"));
  return [
    systemMessage(RECORDS_SYSTEM_TEXT),
    { role: "user", content: campaignSection(input.campaign, setupViewFor(state)) },
    { role: "user", content: sections.join("\n\n") },
  ];
}

function renderSideMessages(input: SidePromptInput, state: CutState): PromptMessage[] {
  return input.kind === "decision"
    ? renderDecisionMessages(input, state)
    : renderRecordsMessages(input, state);
}

export function buildDecisionMessages(input: DecisionPromptInput): PromptMessage[] {
  return renderDecisionMessages(input, initialCutState());
}

export function buildRecordsMessages(input: RecordsPromptInput): PromptMessage[] {
  return renderRecordsMessages(input, initialCutState());
}

export interface SideFitOptions {
  maxCharacters?: number;
  repair?: { previousOutput: string; formatErrors: ValidationIssue[] };
}

function advanceSideCut(
  input: SidePromptInput,
  state: CutState,
  present: ReadonlySet<string>,
): string | null {
  if (input.kind === "decision" && state.decisionTurnsKept > 0) {
    state.decisionTurnsKept -= 1;
    return "side:decision_drop_older_prose";
  }
  if (state.inactiveNpcMode === "full") {
    state.inactiveNpcMode = "stub";
    return "side:inactive_npc_stub";
  }
  if (state.inactiveNpcMode === "stub") {
    state.inactiveNpcMode = "omit";
    return "side:inactive_npc_omit";
  }
  if (!state.omitClosed) {
    const hasClosed =
      input.snapshot.quests.some((quest) => isClosedQuest(quest.status)) ||
      input.snapshot.facts.some((fact) => fact.status === "closed");
    if (hasClosed) {
      state.omitClosed = true;
      return "side:omit_closed";
    }
  }
  if (!state.dropActiveDetail) {
    state.dropActiveDetail = true;
    return "side:drop_active_detail";
  }
  if (!state.pressureMinimal) {
    state.pressureMinimal = true;
    return "side:pressure_minimal";
  }
  const activeFacts = input.snapshot.facts.filter(
    (fact) => fact.status === "active" && fact.kind !== "possession",
  );
  if (state.factsOmittedActive < activeFacts.length) {
    state.factsOmittedActive += 1;
    return "side:omit_active_fact";
  }
  const absentNpc = input.snapshot.npcs.find(
    (npc) => !present.has(npc.id) && !state.omittedNpcIds.has(npc.id),
  );
  if (absentNpc) {
    state.omittedNpcIds.add(absentNpc.id);
    return "side:omit_absent_npc";
  }
  if (!state.presentNpcsCompact) {
    state.presentNpcsCompact = true;
    return "side:compact_present_npcs";
  }
  if (!state.omitWritingDirections && state.premiseLimit === null) {
    state.omitWritingDirections = true;
    return "side:omit_writing_directions";
  }
  if (state.premiseLimit === null) {
    state.premiseLimit = 1000;
    state.playerDescriptionLimit = 1000;
    return "side:cut_setup_1000";
  }
  if (state.questObjectiveLimit === null) {
    state.questObjectiveLimit = 120;
    return "side:cut_objectives_120";
  }
  if (!state.dropQuestLinks) {
    state.dropQuestLinks = true;
    return "side:drop_quest_links";
  }
  if (state.premiseLimit !== 300) {
    state.premiseLimit = 300;
    state.playerDescriptionLimit = 300;
    return "side:cut_setup_300";
  }
  if (!state.omitPremiseAndDescription) {
    state.omitPremiseAndDescription = true;
    return "side:omit_setup_fields";
  }
  if (!state.omitUntiedOpenQuests) {
    state.omitUntiedOpenQuests = true;
    return "side:omit_untied_quests";
  }
  return null;
}

// Side-prompt fit order for the Check decision and Records calls, including
// their one repair turn. Every step runs only while the prompt is still over
// the Records model's character budget:
// 1. Decision only: drop the older of the 2 prose Turns, then the newer.
// 2. Inactive NPCs: stub, then omit (present NPCs keep at least ID and name).
// 3. Omit closed quests and closed facts.
// 4. Drop active-record detail: NPC summary, look, speech, want, next action;
//    quest stakes.
// 5. Pressures keep only ID, name, and goal.
// 6. Omit active facts oldest first, then omit NPCs not present; present NPCs
//    keep only ID and name.
// 7. Omit writing directions; cut premise and player description to 1000 code
//    points.
// 8. Cut open-quest objectives to 120 code points; drop their giver and
//    involved lists.
// 9. Cut premise and player description to 300 code points, then omit them.
// 10. Omit open quests whose giver or involved NPCs are not present.
// Never cut: system message (unit-tested caps: Records 4000, decision 2500),
// title, tone, player name, content boundaries, scene and present NPCs as ID
// and name, pressures as ID/name/goal, tied quests as ID/title/status/120-code
// point objective, the action or Roll and Back off facts, and for Records the
// prose, complication, and opening plan. Repairs include the previous output cut
// to 4000 characters (Records) or 1000 (decision) and at most 20 error lines.
// If a side prompt still does not fit, the decision plays without a roll with
// its notice, and Records takes the prose-only fallback. Prose is never lost.
export function fitSideMessages(input: SidePromptInput, options: SideFitOptions): PromptFitResult {
  const maxCharacters = options.maxCharacters ?? DEFAULT_PROMPT_CHARACTER_BUDGET;
  const state = initialCutState();
  const cuts: string[] = [];
  if (input.kind === "decision") {
    state.decisionTurnsKept = Math.min(2, input.recentTurns.length);
  }
  const present = new Set(input.snapshot.scene.presentIds);
  const build = () => {
    const base = renderSideMessages(input, state);
    if (!options.repair) return base;
    return [...base, repairTurn(input.kind, options.repair.previousOutput, options.repair.formatErrors)];
  };
  let messages = build();
  let characters = messagesCharacters(messages);
  while (characters > maxCharacters) {
    const step = advanceSideCut(input, state, present);
    if (step === null) break;
    cuts.push(step);
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > maxCharacters) {
    return {
      ok: false,
      code: "prompt_capacity",
      characters,
      maxCharacters,
      cuts,
    };
  }
  return { ok: true, messages, characters, cuts };
}

// Convenience aliases used by the server pipeline.
export const fitDecisionMessages = (
  input: DecisionPromptInput,
  options: SideFitOptions = {},
): PromptFitResult => fitSideMessages(input, options);
export const fitRecordsMessages = (
  input: RecordsPromptInput,
  options: SideFitOptions = {},
): PromptFitResult => fitSideMessages(input, options);
export const buildCheckDecisionMessages = buildDecisionMessages;

export function proseCodePointLength(prose: string): number {
  return codePointLength(prose);
}
