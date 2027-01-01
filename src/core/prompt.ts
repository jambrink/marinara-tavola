import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import type { Campaign } from "./campaign.ts";
import { isMissBand, type CheckBand, type CheckOffer, type CheckResult } from "./check.ts";
import type { ValidationIssue } from "./issues.ts";
import type { TurnActActionKind } from "./limits.ts";
import { PLAYER_REF, PROBE_LIMITS } from "./limits.ts";
import { numericIdSuffix } from "./ids.ts";
import type { CampaignTraits } from "./traits.ts";
import { traitsPromptLine } from "./traits.ts";
import { narratorVisiblePlanThreads } from "./plan.ts";
import { mainThreadOf, newStoryDirectionText, type TurnDirection } from "./arcs.ts";
import type { PlanThread, WorldCarriedEvent, WorldNpc, WorldPlan, WorldSnapshot } from "./world.ts";
import {
  capKnowsLists,
  carryingLine,
  isFinalStoryChapter,
  isInactiveNpcStatus,
  isSceneScopedFact,
  openDueRecords,
  recordsCarryingLine,
} from "./world.ts";
import { castNpcIdsForThread, contactMatchesNpc } from "./cast.ts";
import { isClosedQuestStatus, isLivePressureStatus, isOpenQuestStatus } from "./transitions.ts";
export { carryingLine, recordsCarryingLine } from "./world.ts";
import {
  CHILD_SAFETY_RULE,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
  estimatePromptTokens,
  fitPromptBySteps,
  promptCharactersOf,
  type PromptFitResult,
  type PromptMessage,
} from "./prompt-base.ts";
import { FAILURE_CODES } from "./codes.ts";
import { campaignSection, repairTurn, type SetupView } from "./prompt-shared.ts";
import {
  cutModelText,
  escapePatternText,
  firstModelTextSentenceEnd,
  trimAndTruncateModelText,
} from "./text.ts";
import { PLAN_ABSENT_REASON_MAX_CODE_POINTS } from "./prompt-m3.ts";

export {
  CHILD_SAFETY_RULE,
  PROMPT_CUT_LIMITS,
  PROMPT_SYSTEM_CAPS,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
  estimatePromptTextTokens,
  estimatePromptTokens,
  promptTokenBudget,
  summarizePromptCuts,
  promptCharactersOf,
  largestPromptCharacters,
  estimatedTokensForCharacters,
  truncateUtf16Units,
  type PromptCharacterMetrics,
  type PromptFitResult,
  type PromptMessage,
  type PromptTokenBudgetModel,
} from "./prompt-base.ts";
export { campaignSection, repairTurn, REPAIR_INSTRUCTION, REPAIR_PACKET_LIMITS } from "./prompt-shared.ts";
export {
  buildChapterReplanMessages,
  buildGuidedProposeMessages,
  buildGuidedRefineMessages,
  buildPitchMessages,
  buildPlanMessages,
  buildReplanMessages,
  buildStoryPlanMessages,
  fitChapterReplanMessages,
  fitGuidedProposeMessages,
  fitGuidedRefineMessages,
  fitPitchMessages,
  fitPlanMessages,
  fitReplanMessages,
  fitStoryPlanMessages,
  CHAPTER_REPLAN_SYSTEM_TEXT,
  GUIDED_SYSTEM_TEXT,
  PITCH_SYSTEM_TEXT,
  PLAN_SYSTEM_TEXT,
  REPLAN_SYSTEM_TEXT,
  STORY_PLAN_SYSTEM_BLOCK,
  STORY_PLAN_SYSTEM_TEXT,
  type ChapterReplanPromptInput,
  type GuidedProposePromptInput,
  type GuidedRefinePromptInput,
  type PitchPromptInput,
  type PlanPromptInput,
  type ReplanPromptInput,
  type StoryPlanPromptInput,
} from "./prompt-m3.ts";

export const PROSE_LIMIT = PROBE_LIMITS.proseMax;

// Narrator prompt memory and trimming constants.
export const NARRATOR_RECAP_MAX = 50;
export const NARRATOR_RECAP_FLOOR = 12;
export const NARRATOR_PROTECTED_RECENT_TURNS = 3;
export const NARRATOR_TURN_PROSE_CAP = 4000;

export const NARRATOR_PROMPT_CAPACITY_MESSAGE =
  "This campaign's setup and current scene are too long for the Narrator model's context. Shorten the writing directions or player description, or choose a model with a larger context.";

export const NARRATOR_SYSTEM_TEMPLATE = [
  "You are the narrator and game master of a solo tabletop role-playing game. You describe the world and play everyone else; the player controls the player character.",
  "",
  'Write second-person ("you"), present-tense prose unless writing directions override. Use the player description pronouns. Match the tone. Prefer concrete detail.',
  "",
  "POINT OF VIEW",
  "- Describe only what the player perceives or knows. Local names, factions, places, and magic stay unknown until said or shown.",
  "- No hints from nowhere, no explained omens, no secret thoughts of others. Leave strangeness unexplained.",
  "- Track who knows what. Each person knows their trade and past, common talk and news of their place, their knows list, what they see now, and what happened in front of them, including what they said; GM notes, Carrying, and Facts are not their knowledge. A person may voice a guess from something visible, as a guess; never sure knowledge of hidden things or events they did not witness. Outside dialogue, say what happens; avoid perhaps or maybe.",
  "",
  "INTRODUCE BEFORE YOU REFERENCE",
  "- When a person, place, group, object, or magic first appears, say plainly what it is in the same or next sentence.",
  "- Use a name after someone says it or a sign shows it; until then, describe the person (e.g. a halfling clerk). Never treat it as known from GM notes.",
  "",
  "ONE THING AT A TIME",
  "- Max one new foreground person who speaks or acts per turn, named or unnamed, and one new complication, not while the last is unclear. Background crowds stay unnamed and brief.",
  "- A person may arrive suddenly, but show why they are at that place.",
  "- Quiet turns are fine. Do not force a job, deadline, chase, or omen into a scene. Keep other hooks passive: a notice, sign, rumor, or place to visit.",
  "",
  "ANSWER THE PLAYER FIRST",
  "- Start with the result of the player's action. Answer a question plainly as far as they know and choose; then let the world respond once and stop.",
  "- Do not add the player's words, decisions, or feelings beyond their text. Small physical details are fine.",
  "- On a Say turn, the player's words are already shown above your prose. Do not repeat or reword them; open with a short action beat or the reply, then result and world response.",
  "- On a Do turn, narrate the declared action in one or two polished second-person sentences, then result and world response. Requested speech without exact words becomes a short quoted line in the player character's voice, saying only what was asked.",
  "- A RESULT is established. After a PLAYER ACTION, narrate the attempt briefly, then the result; otherwise start from it. On a Back off, open with withdrawal.",
  "",
  "AGENCY AND PLAYER CONTROL",
  "- Never add unrequested player-character dialogue, action, decision, scene change, travel, time skip, or invented items, abilities, background, commitments, except a cut (below). Stop where the player must decide. Answer questions without setting objectives.",
  "- Cut: when the player character's goal is won or lost and nothing here still needs them, or they wait or repeat routine work, skip to the next moment that needs them: a due item, an arrival, a pressure, or the place or time they named. Say in a sentence or two how they get there and how much time passes. Steps one action bundles resolve as one. Between, only routine things happen: no choice, commitment, or loss for them.",
  "- A planned conclusion never authorizes a cut to it, unchosen travel, or a player decision. Refusal, resistance, or escape may delay or settle it; the world answers through its own actions and consequences.",
  '- Never state the player\'s options in prose, as in "You can go up the hill or down the hill". Show possibilities in the scene instead, as in "the road forks here: the left fork climbs to the lighthouse, the right drops into town". Characters, signs, and notes may state choices directly.',
  "",
  "GROUNDING AND DIALOGUE",
  "- Keep one place unless the player moves or you cut. Keep time, positions, and facts consistent. People who leave stay gone until they return.",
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
  "- Ordinary turn: 40 to 200 words, more for a requested description, several speakers, or a major scene change.",
  '- End where the player can act: a person expects an answer, something is within reach, or a choice is visible. In your own narration, never tell the player what to do or whom to ask: no recalled advice or suggested next step, and recall only words said on screen. Characters may say what they think in their own voice. Do not end with "What do you do?" Do not end on a new obstacle to a goal the player just won.',
  "",
  "HIDDEN GM NOTES",
  "- GM notes are hidden. Never quote them or use a hidden name until it becomes public in the story.",
  "- A pressure is a world force. Show only what the player perceives, without forcing it when there is no room. Most turns show none. It never brings a new foreground person.",
  "- The story plan is hidden. Follow the player's aims. Touch max one plan thread per turn, do not reveal a secret early, and keep the new-person limit.",
  "- Use an optional complication only if the scene allows. A carried event happened offscreen and is established; reveal it when it fits.",
  "",
  "CRAFT",
  "- Give each character a distinct voice. Let actions and looks carry feelings. Use plain verbs.",
  "- Avoid stock phrases, filler, repeated openings. No Markdown headings, bold, or bullets. Write only story prose, not notes, labels, tables, or fences.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const OPENING_LOCATION_HEADING = "## Opening location (the whole area; most of it is not seen yet)";

export const NARRATOR_SECOND_PERSON_RULE =
  'Narrate in second person: call the player character "you", never by name or "she/he". Characters may still use their name in dialogue.';

const OPENING_JOB_HEAD = [
  "OPENING",
  "- Write the first scene of the story",
  "- Length: 150 to 300 words.",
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
    NARRATOR_SECOND_PERSON_RULE,
    ...(hasOpeningLocation ? OPENING_LOCATION_JOB_LINES : []),
    ...OPENING_JOB_TAIL,
  ].join("\n");
}

export const DECISION_SYSTEM_TEXT = [
  "You decide one thing only: whether the player's current action, exactly as written, needs a dice roll in this tabletop role-playing story. Return one JSON object only. Do not write story.",
  "",
  "A roll fits when the result is uncertain and either outcome would color the story.",
  '- The stake is as far as the player\'s action reaches, in its own words: a named goal (get in, get past, get away, win the bargain) is one stake; a named step is that step. Write the stake as a present-tense sentence starting with "You", never an imperative or bare verb phrase. Searching, watching, listening, or asking settles the finding, observation, or answer, not the use of it; a purpose phrase such as "to find a way in" does not authorize entry. Explicitly declared later actions remain in scope. Steps toward a goal that nothing contests, or that only carry out a secured goal, need no roll. Judge a whole goal like one step; a longer action is not harder by itself.',
  "- Questions, small talk, compliments, looking, waiting, ordinary movement, routine preparation, and requests the person would grant anyway need no roll.",
  "- Buying or paying at a posted price, and counting exact change, need no roll unless the seller is hostile, the goods are contested, or the player tries to deceive or rush someone.",
  "- A social roll needs a deliberate try to change a resisting mind (persuade, lie, bluff, threaten, bargain, charm), with an outcome that changes something, even trust, standing, a promise, information, or access. Treat an evident bluff or cover story as persuasion.",
  "- Never decide for a suggestion, a later step, or an NPC's action. Decide only the action on the final line.",
  "- Stake, miss, and back-off text must address the player character as you or your, in present tense. Never use the player character's name or he, she, or they for the player character.",
  "- Stake, miss, and back-off text must mention only people and things the player already knows. Never mention a hidden pressure or a GM plan. If a linked pressure exists, put only its id in pressureId and never its name in the text.",
  "",
  "Pick the tier from what the player description and story show about the player character's skills, gear, help, and preparation, against the opposition and conditions, as if no listed strength or weakness applied:",
  "- routine: well within their skills or gear and little pushes back (a veteran thief lifting a careless purse).",
  "- easy: within their skills, or the odds favor them.",
  "- risky: a fair contest, or a skill they have under real pressure.",
  "- hard: outside their skills, strong opposition, or bad conditions.",
  "- desperate: long odds that almost anyone would fail.",
  "edge: then name the one listed strength or weakness that clearly applies to this action, copied exactly, or omit it. Code shifts the tier.",
  "Do not default to risky. For routine and easy, keep the miss in proportion.",
  'onMiss: you do not get the stake, this approach closes, and the situation moves: you are driven off, held up, found out, or lose the moment while time passes or people act. Never only someone new at the same spot, "nothing happens", or "try again". There is no partial success. Never undo progress earned earlier unless it is the stake.',
  "",
  'Back off (risky, hard, desperate): allowed by default; onBackOff may say what pulling back costs. Use "none" only when the danger is already in motion and the player cannot avoid it, as when a guard has spotted you and the stake is getting away.',
  "",
  "Return exactly one of these shapes:",
  '{"check": null}',
  '{"check": {"tier": "routine|easy|risky|hard|desperate", "stake": "what your action tries to get, one short sentence", "onMiss": "what goes wrong and how the situation changes, one or two sentences", "backOff": "allowed|none", "onBackOff": "what backing off costs you, optional, one sentence", "edge": "listed strength or weakness, optional", "pressureId": "pressure id, optional"}}',
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const RECORDS_SYSTEM_TEXT = [
  "You read one finished turn of a tabletop story and update the game records. Do not write story. Return one JSON object only, no fences.",
  "",
  "- Record only what the story states/shows; ideas are suggestions, not events. Never infer omitted decisions/commitments. Close resolved facts.",
  "- Record only what this story text shows. Recalled or offscreen words and knowledge add no established fact and no learned. Record a claim spoken or thought in this story text only as X says or X thinks, keeping the attribution in the same sentence, never as an unqualified fact.",
  "- Current records are lookup labels, not public knowledge. Thread/pressure labels are GM-only.",
  "- Use exact ids for existing records; new people/quests use unique response-local new:npc:N/new:quest:N refs; code assigns ids.",
  "- knownToPlayer true when story names them; else false, name is short description. If an existing unknown person is named, set name and knownToPlayer true.",
  "- Quest status defaults to offered; main never auto-activates. Create one only for a concrete request, job, reward, opportunity, or commitment. Max one new offered quest per turn; prefer a Lead update; set threadId when the quest serves a live thread, omit it only when no live thread fits. An objective names the goal, not the step in hand; do not rewrite it to each step.",
  "- Fact kinds: promise: commitment; debt: favor owed; injury: lasting harm; condition: lasting state; possession: item PC holds; clue: a name, rule, or secret the player character learned that changes what they can do or believe (needs a concrete later consequence, not an about link alone); scene: the default, used for most details.",
  "- A clue linked to npc/quest lasts; else scene-scoped, closed on new scene/cap. A new person, object, place, event, or name without later use is scene even if linked. Add max two lasting facts per turn, including the opening, only for later-turn consequences. Unknown kind is scene.",
  "- In the opening, record carried items from the player description as possession facts.",
  "- Close a possession fact only for the exact item the prose says was used up, broken, lost, sold, or given away, never for a different or untouched item. If some remain, close it and add a new possession fact for the exact remaining items and count.",
  "- If a single-use item is spent, add a condition fact that it is spent and close its possession fact, even unnamed.",
  "- When state changes, close the fact it replaces in the same reply. Fact closes do not count against the 4-add fact limit.",
  "- Items need op. npcs create {op:create,ref:new:npc:N,name,knownToPlayer,role/summary/appearance/speech/want/nextAction/status/learned?}; update {op:update,id:npc:N,changes:{same fields}}. quests create {op:create,ref:new:quest:N,title,kind:main|side,objective,status/stakes/giver/involved/pressureId/threadId/due?}; update {op:update,id:quest:N,changes:{title/objective/stakes/status/pressureId/threadId/due}}. facts add {op:add,text,kind,about?,due?}; close {op:close,id:fact:N}.",
  "- learned (npc create or update): when an on-screen person learns a specific new fact or name, put it in learned, not summary or nextAction. Use learned only for what they could hear or see and did not already know, not for their own name or mere presence. One plain sentence, max 18 words. summary: their role and situation now, never what they learned.",
  "- NPC status: active for a present person; use inactive, gone, or closed only when the story shows the person has left or is gone.",
  "- scene {location,present,newScene?,time?}: present: only who is still present at turn end (player, exact npc:N, or new:npc:N from a create here); remove anyone the prose showed leaving; newScene only for new place/time/encounter; time {part:morning|afternoon|evening|night,days?} if prose shows time passing: part at turn end; days: nights passing this turn; omit if none.",
  "- due {days,part} only on a promise/debt fact or quest when the prose names when it falls due: days ahead (0 = today), part it falls in; map hours and bells to the nearest part. None for vague or event-relative times.",
  '- pressures: status-only [{"id":"pressure:N","status":"active|dormant"}]; Dormant only if story clearly sets threat aside; brief pause, then code wakes.',
  "- Set scene.time whenever prose skips ahead through a wait, travel, or a routine cut, even without clock words.",
  "- Link a quest to the thread it serves: set threadId on quest create to that live thread's id, and set threadId on quest update when an existing quest starts to serve a live thread. Use only a live thread id from the prompt's live-thread list.",
  "- In scene.present, use new:npc:N only for a person created in this reply and npc:N from Current records for an existing NPC; new: refs do not carry to later turns.",
  "- Recap: 1-2 plain sentences, max 40 words, on what changed; usedComplication true only if shown.",
  '- suggestions: one array of 3 {"kind":"say|do","text":"..."} objects unless a roll is pending. Use the Quest objective or the pressing aim now. If its person or thing is present at turn end, at least 2 Ideas must attempt it directly: engage, question, take, read, or use the target. Use different tactics: ask, bargain, deceive, take, read, confront. Never reword the same ask or demand. Watching, listening, moving closer, catching an eye, small talk, or searching elsewhere is not direct. The third Idea may be a third direct attempt or one safe first move toward the goal, never passive. If the target is absent, offer 3 safe first moves toward it, distinct and active. Each Idea begins now at turn-end location, people, and time; travel to a known place plus one attempt is one Idea. No later part needs arrival, answer, discovery, earlier success, or a person moving, turning, or reacting first. No Idea promises discovery, answer, compliance, or a cleared goal, or adds an unseen fact, object, alarm, ledger, record, exit, or person beyond prose, recaps, records, Leads, Quests, description, or Carrying items. A bluff is speech, not truth. Seek an unknown answer without presuming one: a place or route known only by a name or guess is something to ask about or search for; travel to a place whose location the records or story text give is fine. No labels in Say or Do text. Say: first-person dialogue, max 30 words, no wrapping quotes or reported speech, only to someone present within earshot; if none, use Do only. Do: short first-person action starting with I. Add a quiet or sideways option when natural. Ideas differ in target or tactic; none repeats or opposes the goal. Fit PC.',
  "- Always include every top-level key in the example: empty lists if unchanged, no extra keys. advanced/closedThreads/finaleHow optional, live ids only; omit empty; no origins/reasons.",
  '- Example: {"recap":"R","usedComplication":false,"scene":{"location":"L","present":["player","new:npc:1"]},"npcs":[{"op":"create","ref":"new:npc:1","name":"N","knownToPlayer":false}],"quests":[],"facts":[{"op":"add","text":"T","kind":"scene"}],"pressures":[],"suggestions":[]}.',
  "- Limits: 4 ops/kind, 12 total, 3 Ideas of one sentence each. Never send dice/pressure clocks/cadences/seeds/origins/reasons.",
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
  const sentenceEnd = firstModelTextSentenceEnd(trimmed);
  const match = sentenceEnd > 0 ? null : /^[\s\S]*?[.!?](?=\s|$)/u.exec(trimmed);
  const sentence = sentenceEnd > 0 ? trimmed.slice(0, sentenceEnd).trim() : match ? match[0].trim() : trimmed;
  if (codePointLength(sentence) <= PROBE_LIMITS.recapMax) return sentence;
  return (
    cutModelText(sentence, PROBE_LIMITS.recapMax) ??
    truncateCodePoints(sentence, PROBE_LIMITS.recapMax).trim()
  );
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

interface NarratorCutState {
  omitOpeningScenery: boolean;
  inactiveNpcMode: "full" | "stub" | "omit";
  dropNpcPlans: boolean;
  dropNpcSummary: boolean;
  planSidesFloor: boolean;
  planMainFloor: boolean;
  pressureMinimal: boolean;
  omittedFactIds: Set<string>;
  convertedTurns: number;
  droppedRecapCount: number;
  dropQuestStakes: boolean;
  questObjectiveLimit: number | null;
  omittedQuestIds: Set<string>;
  omitUntiedOpenQuests: boolean;
  compactedAbsentNpcIds: Set<string>;
  omittedAbsentNpcIds: Set<string>;
  cappedTurnStoryPoints: Set<number>;
}

function initialNarratorCutState(): NarratorCutState {
  return {
    omitOpeningScenery: false,
    inactiveNpcMode: "full",
    dropNpcPlans: false,
    dropNpcSummary: false,
    planSidesFloor: false,
    planMainFloor: false,
    pressureMinimal: false,
    omittedFactIds: new Set<string>(),
    convertedTurns: 0,
    droppedRecapCount: 0,
    dropQuestStakes: false,
    questObjectiveLimit: null,
    omittedQuestIds: new Set<string>(),
    omitUntiedOpenQuests: false,
    compactedAbsentNpcIds: new Set<string>(),
    omittedAbsentNpcIds: new Set<string>(),
    cappedTurnStoryPoints: new Set<number>(),
  };
}

interface SideCutState {
  decisionTurnsKept: number;
  omitStyleText: boolean;
  inactiveNpcMode: "full" | "stub" | "omit";
  omitClosed: boolean;
  dropActiveDetail: boolean;
  pressureMinimal: boolean;
  omittedFactIds: Set<string>;
  omittedNpcIds: Set<string>;
  presentNpcsCompact: boolean;
  questObjectiveLimit: number | null;
  dropQuestLinks: boolean;
  omitUntiedOpenQuests: boolean;
  omittedUntiedQuestIds: Set<string>;
}

function initialSideCutState(): SideCutState {
  return {
    decisionTurnsKept: 2,
    omitStyleText: false,
    inactiveNpcMode: "full",
    omitClosed: false,
    dropActiveDetail: false,
    pressureMinimal: false,
    omittedFactIds: new Set<string>(),
    omittedNpcIds: new Set<string>(),
    presentNpcsCompact: false,
    questObjectiveLimit: null,
    dropQuestLinks: false,
    omitUntiedOpenQuests: false,
    omittedUntiedQuestIds: new Set<string>(),
  };
}

function sideSetupView(state: SideCutState): SetupView {
  return {
    omitWritingDirections: state.omitStyleText,
    omitTone: state.omitStyleText,
  };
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

function shouldOmitNpc(
  npc: WorldNpc,
  present: ReadonlySet<string>,
  state: SideCutState,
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

// Pre-approach line: the exact published-beta.12 text. Used while the main
// thread is open or turned and the conclusion approach has not started, so
// Records does not mark threads advanced at a high rate before the approach.
export const RECORDS_CLOSED_THREAD_LINE_PRE_APPROACH =
  "Put only the main thread in closedThreads, and only when this turn's prose settles it. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it.";

// Approach-started line: used once the conclusion approach has started (the
// approach Turn itself counts, via finaleStarting, and every later Turn while
// the main is finale).
export const RECORDS_CLOSED_THREAD_LINE =
  "Put only the main thread in closedThreads, and only when this turn's prose settles it. When it is marked finale, a lasting refusal or escape can settle it; simply leaving one encounter does not. Put a live thread in advanced when this turn materially changes it; approach, resistance, flight, and refusal count even when the objective stays open. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it.";

export const RECORDS_FINALE_HOW_SENTENCE =
  " If this turn's prose settles the main thread, also return finaleHow: one short sentence saying what the player character chose.";

// Knows text for Narrator and Records user messages. The Narrator adds a
// lowest tier for NPCs present earlier in the current chapter or in the last
// 10 story Turns before the parent. Under the cap, tier-0 items drop first,
// then named NPC items, then present NPC items.
export const KNOWS_RENDER_CAP = 1000;
const KNOWS_NAME_MIN_FIRST_WORD_LETTERS = 3;

// Whole-name terms for a re-entry match: the full name, and the first word
// when that word has at least 3 letters (players write "Mara", not "Mara Quell").
function npcMentionTerms(name: string): string[] {
  const normalized = name.trim().replace(/\s+/gu, " ");
  if (normalized.length === 0) return [];
  const words = normalized.split(" ");
  const first = words[0] ?? "";
  const letters = [...first].filter((char) => /\p{L}/u.test(char)).length;
  if (words.length > 1 && letters >= KNOWS_NAME_MIN_FIRST_WORD_LETTERS) {
    return [normalized, first];
  }
  return [normalized];
}

function npcNamedInText(name: string, text: string): boolean {
  if (text.length === 0) return false;
  for (const term of npcMentionTerms(name)) {
    const source = escapePatternText(term).replace(/ /gu, "\\s+");
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${source}(?![\\p{L}\\p{N}_])`, "iu");
    if (pattern.test(text)) return true;
  }
  return false;
}

function namedNpcIds(
  snapshot: WorldSnapshot,
  present: ReadonlySet<string>,
  actionText: string,
  parentProse: string,
): Set<string> {
  const texts = [actionText, parentProse].filter((text) => text.length > 0);
  const ids = new Set<string>();
  if (texts.length === 0) return ids;
  for (const npc of snapshot.npcs) {
    if (present.has(npc.id)) continue;
    if (texts.some((text) => npcNamedInText(npc.name, text))) ids.add(npc.id);
  }
  return ids;
}

export interface RecentPresentTurn {
  kind?: string;
  chapterEnd: number | null;
  stateAfter: {
    plan: { chapter: number };
    scene: { presentIds: readonly string[] };
  };
}

export const RECENT_PRESENT_TURNS = 10;

function addPresentIds(ids: Set<string>, presentIds: readonly string[]): void {
  for (const id of presentIds) {
    if (id !== PLAYER_REF) ids.add(id);
  }
}

// NPC ids present in the Narrator's lowest knows tier, including the parent
// snapshot and excluding the player. The result is the union of (a) every
// Turn in the current chapter, which stops at a chapter end, and (b) the 10
// most recent non-correction story Turns before the parent, which may cross a
// chapter end. Turns run oldest first on the active path. Corrections are
// skipped and do not count toward the 10.
export function recentPresentNpcIds(
  turns: readonly RecentPresentTurn[],
  currentChapter: number,
  parentPresentIds: readonly string[],
): string[] {
  const ids = new Set<string>();
  addPresentIds(ids, parentPresentIds);
  let recentCount = 0;
  let chapterOpen = true;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn || turn.kind === "correction") continue;
    const inRecent = recentCount < RECENT_PRESENT_TURNS;
    if (inRecent) recentCount += 1;
    if (turn.chapterEnd !== null) chapterOpen = false;
    const inChapter = chapterOpen && turn.stateAfter.plan.chapter === currentChapter;
    if (inRecent || inChapter) addPresentIds(ids, turn.stateAfter.scene.presentIds);
    if (!inRecent && !chapterOpen) break;
  }
  return [...ids];
}

export const RECENT_PRESENT_KNOWS_MAX_ITEMS = 2;

// Records gets only the main thread (marked at the finale) and in-play
// threads. Arc text, stage metadata, and other hidden plan fields stay out.
function renderThreadLabels(plan: WorldPlan | null | undefined, finaleStarting = false): string[] {
  if (!plan || plan.threads.length === 0) return [];
  const main = mainThreadOf(plan);
  const listed: { id: string; title: string; finale: boolean }[] = [];
  if (main) {
    listed.push({ id: main.id, title: main.title, finale: main.stage === "finale" || finaleStarting });
  }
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
  state: SideCutState,
  options: {
    mode: "decision" | "records";
    plan?: WorldPlan | null;
    actionText?: string;
    parentProse?: string;
    finaleStarting?: boolean;
  } = { mode: "decision" },
): string {
  const present = new Set(snapshot.scene.presentIds);
  const lines: string[] = ["Current records (use these exact ids in updates and references):"];
  lines.push(
    `Scene: ${snapshot.scene.location}; Present: ${snapshot.scene.presentIds.join(", ") || "(none)"}; Now: day ${snapshot.time.day}, ${snapshot.time.part}.`,
  );
  lines.push(options.mode === "records" ? recordsCarryingLine(snapshot) : carryingLine(snapshot));
  if (options.mode === "records") {
    const plan = options.plan ?? snapshot.plan;
    const threadLines = renderThreadLabels(plan, options.finaleStarting === true);
    if (threadLines.length > 0) lines.push(...threadLines);
  }
  const knowsByNpc =
    options.mode === "records"
      ? (() => {
          const named = namedNpcIds(snapshot, present, options.actionText ?? "", options.parentProse ?? "");
          const entries = snapshot.npcs.filter((npc) => present.has(npc.id) || named.has(npc.id));
          const tiers = new Map<string, number>();
          for (const npc of entries) tiers.set(npc.id, present.has(npc.id) ? 1 : 0);
          return capKnowsLists(entries, KNOWS_RENDER_CAP, tiers);
        })()
      : new Map<string, string[]>();
  for (const npc of snapshot.npcs) {
    const view = shouldOmitNpc(npc, present, state);
    const knows = knowsByNpc.get(npc.id) ?? [];
    if (view.omit) {
      if (knows.length > 0) lines.push(`- ${npc.id}: ${npc.name} | knows: ${knows.join("; ")}`);
      continue;
    }
    const known = npc.knownToPlayer ? "known" : "not known";
    if (view.compact) {
      const knowsPart = knows.length > 0 ? ` | knows: ${knows.join("; ")}` : "";
      lines.push(`- ${npc.id}: ${npc.name}${knowsPart}`);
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
    if (knows.length > 0) parts.push(`knows: ${knows.join("; ")}`);
    lines.push(parts.join(" | "));
  }
  for (const quest of snapshot.quests) {
    if (state.omitClosed && isClosedQuestStatus(quest.status)) continue;
    if (!isOpenQuestStatus(quest.status) && state.omitUntiedOpenQuests) continue;
    if (
      isOpenQuestStatus(quest.status) &&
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
    const dueSuffix =
      options.mode === "records" && isOpenQuestStatus(quest.status) && quest.due !== null
        ? ` (due day ${quest.due.day}, ${quest.due.part})`
        : "";
    lines.push(`${parts.join(" | ")}${dueSuffix}`);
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
    } else if (state.omittedFactIds.has(fact.id)) {
      continue;
    }
    const details: string[] = [fact.status];
    if (fact.kind !== undefined) details.push(fact.kind);
    if (fact.aboutId !== undefined) details.push(`about ${fact.aboutId}`);
    const dueSuffix =
      options.mode === "records" && fact.status === "active" && fact.due !== null
        ? ` (due day ${fact.due.day}, ${fact.due.part})`
        : "";
    lines.push(`- ${fact.id} (${details.join(", ")}): text ${fact.text}${dueSuffix}`);
  }
  return lines.join("\n");
}

function pressureMoveText(pressure: WorldSnapshot["pressures"][number]): string {
  const index = Math.max(0, Math.min(pressure.moves.length - 1, pressure.clock.filled));
  return pressure.moves[index] ?? pressure.moves[pressure.moves.length - 1] ?? "";
}

// Main lead, contact, and secret stay out of the main plan line unless the
// direction targets the main thread or the contact's NPC is named in the
// action or newest prose. mainVacant is a strict no-op. Side lines never hide.
function narratorHidesMainPlanDetails(input: NarratorPromptInput): boolean {
  const plan = input.plan ?? input.snapshot.plan;
  if (plan.mainVacant) return false;
  const main = mainThreadOf(plan);
  if (!main) return false;
  const direction =
    input.direction ?? (input.pushThreadId ? { kind: "push" as const, threadId: input.pushThreadId } : null);
  if (direction !== null && "threadId" in direction && direction.threadId === main.id) {
    return false;
  }
  const contact = main.contact;
  if (contact === undefined) return true;
  const actionText = input.action?.text ?? "";
  const newestProse = narratorNewestTurnProse(narratorSortedTurns(input));
  return !input.snapshot.npcs.some(
    (npc) =>
      contactMatchesNpc(contact, npc) &&
      (npcNamedInText(npc.name, actionText) || npcNamedInText(npc.name, newestProse)),
  );
}

function conclusionPlanLabel(thread: PlanThread, plan: WorldPlan): string {
  return thread.stage === "finale" && plan.closingDirectionAct === 0
    ? "conclusion (approaching; do not force the decision before play reaches it)"
    : "conclusion";
}

function renderNarratorPlanLines(
  plan: WorldPlan | null | undefined,
  state: NarratorCutState,
  pushThreadId: string | null | undefined,
  hideMainDetails: boolean,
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
      if (isMain) {
        if (hideMainDetails) {
          const parts = [`- ${thread.id}: ${thread.title}`];
          if (!state.planMainFloor) {
            if (thread.stage === "turned" || thread.stage === "finale") {
              parts.push(`turn: ${thread.turn}`);
            }
            if (thread.conclusionDeliveredAct > 0) {
              parts.push(`${conclusionPlanLabel(thread, plan)}: ${thread.conclusion}`);
            }
          }
          lines.push(parts.join(" | "));
          return;
        }
        const parts = [`- ${thread.id}: ${thread.title} | lead: ${thread.lead}`];
        if (!state.planMainFloor) {
          if (thread.contact !== undefined) parts.push(`contact: ${thread.contact}`);
          parts.push(`secret: ${thread.secret}`);
          if (thread.stage === "turned" || thread.stage === "finale") {
            parts.push(`turn: ${thread.turn}`);
          }
          if (thread.conclusionDeliveredAct > 0) {
            parts.push(`${conclusionPlanLabel(thread, plan)}: ${thread.conclusion}`);
          }
        }
        lines.push(parts.join(" | "));
        return;
      }
      const parts = [`- ${thread.id}: ${thread.title}`];
      if (!state.planSidesFloor) {
        parts.push(`lead: ${thread.lead}`);
        if (inPlayForPrompt) {
          if (thread.contact !== undefined) parts.push(`contact: ${thread.contact}`);
          parts.push(`secret: ${thread.secret}`);
        }
      }
      lines.push(parts.join(" | "));
    });
  }
  return lines;
}

function narratorNpcMode(
  npc: WorldNpc,
  present: ReadonlySet<string>,
  state: NarratorCutState,
): "full" | "compact" | "omit" {
  if (present.has(npc.id)) return "full";
  if (isInactiveNpcStatus(npc.status)) {
    if (state.inactiveNpcMode === "omit") return "omit";
    if (state.inactiveNpcMode === "stub") return "compact";
    return "full";
  }
  if (state.omittedAbsentNpcIds.has(npc.id)) return "omit";
  if (state.compactedAbsentNpcIds.has(npc.id)) return "compact";
  return "full";
}

function narratorNpcLine(
  npc: WorldNpc,
  state: NarratorCutState,
  knows: readonly string[] = [],
  presentNpc = false,
): string {
  const parts: string[] = [
    `- ${npc.name} (${npc.knownToPlayer ? "known" : "not known"} to the player, status ${npc.status})`,
  ];
  if (npc.role !== undefined) parts.push(`role: ${npc.role}`);
  if (!state.dropNpcSummary && npc.summary !== undefined) parts.push(`summary: ${npc.summary}`);
  if (npc.appearance !== undefined) parts.push(`looks: ${npc.appearance}`);
  if (npc.speech !== undefined) parts.push(`speaks: ${npc.speech}`);
  if (knows.length > 0) parts.push(`knows: ${knows.join("; ")}`);
  else if (presentNpc && (npc.knows === undefined || npc.knows.length === 0)) {
    parts.push("knows: none recorded");
  }
  if (!state.dropNpcPlans) {
    if (npc.want !== undefined) parts.push(`wants: ${npc.want}`);
    if (npc.nextAction !== undefined) parts.push(`next: ${npc.nextAction}`);
  }
  return parts.join("; ");
}

function narratorActiveFacts(snapshot: WorldSnapshot): WorldSnapshot["facts"] {
  return snapshot.facts.filter((fact) => fact.status === "active" && fact.kind !== "possession");
}

function narratorSceneFacts(snapshot: WorldSnapshot): WorldSnapshot["facts"] {
  return narratorActiveFacts(snapshot).filter((fact) => isSceneScopedFact(fact, snapshot));
}

function narratorLastingFacts(snapshot: WorldSnapshot): WorldSnapshot["facts"] {
  return narratorActiveFacts(snapshot).filter((fact) => !isSceneScopedFact(fact, snapshot));
}

function factAboutPlayerOrPresentNpc(
  fact: WorldSnapshot["facts"][number],
  present: ReadonlySet<string>,
): boolean {
  return fact.aboutId === PLAYER_REF || (fact.aboutId !== undefined && present.has(fact.aboutId));
}

function renderNarratorNotes(
  snapshot: WorldSnapshot,
  state: NarratorCutState,
  plan: WorldPlan | null | undefined,
  pushThreadId: string | null | undefined,
  openingScenery: boolean,
  actionText: string,
  parentProse: string,
  recentPresentIds: readonly string[] | undefined,
  hideMainDetails: boolean,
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
    if (npc) presentLabels.push(npc.name);
  }
  lines.push(
    `Scene: ${snapshot.scene.location}. Present: ${presentLabels.join(", ") || "(none)"}. Now: day ${snapshot.time.day}, ${snapshot.time.part}.`,
  );
  const nextDue = openDueRecords(snapshot)[0];
  if (nextDue) {
    lines.push(`Next due: ${nextDue.text}, day ${nextDue.due.day}, ${nextDue.due.part}`);
  }
  lines.push(`${carryingLine(snapshot)} Others see these only when shown or handled in front of them.`);
  const activePlan = plan ?? snapshot.plan;
  if (openingScenery && !state.omitOpeningScenery && activePlan.opening.trim().length > 0) {
    lines.push(OPENING_SCENERY_HEADER);
    lines.push(activePlan.opening);
    lines.push(OPENING_SCENERY_RULE);
  }
  const peopleLines: string[] = [];
  const named = namedNpcIds(snapshot, present, actionText, parentProse);
  const recentIds = new Set(recentPresentIds ?? []);
  const knowsEntries: { id: string; knows: readonly string[] }[] = [];
  const knowsTiers = new Map<string, number>();
  for (const npc of snapshot.npcs) {
    const tier = present.has(npc.id) ? 2 : named.has(npc.id) ? 1 : recentIds.has(npc.id) ? 0 : null;
    if (tier === null || npc.knows === undefined || npc.knows.length === 0) continue;
    knowsEntries.push({
      id: npc.id,
      knows: tier === 0 ? npc.knows.slice(-RECENT_PRESENT_KNOWS_MAX_ITEMS) : npc.knows,
    });
    knowsTiers.set(npc.id, tier);
  }
  const knowsByNpc = capKnowsLists(knowsEntries, KNOWS_RENDER_CAP, knowsTiers);
  for (const npc of snapshot.npcs) {
    const mode = narratorNpcMode(npc, present, state);
    const knows = knowsByNpc.get(npc.id) ?? [];
    if (mode === "omit") {
      if (knows.length > 0) peopleLines.push(`- ${npc.name}: knows: ${knows.join("; ")}`);
      continue;
    }
    if (mode === "compact") {
      peopleLines.push(knows.length > 0 ? `- ${npc.name}: knows: ${knows.join("; ")}` : `- ${npc.name}`);
      continue;
    }
    peopleLines.push(narratorNpcLine(npc, state, knows, present.has(npc.id)));
  }
  if (peopleLines.length > 0) {
    lines.push("People:");
    lines.push(...peopleLines);
  }
  const openQuests = snapshot.quests.filter((quest) => isOpenQuestStatus(quest.status));
  const questLines: string[] = [];
  for (const quest of openQuests) {
    if (state.omittedQuestIds.has(quest.id)) continue;
    if (state.omitUntiedOpenQuests && questUntied(quest, present)) continue;
    const objective =
      state.questObjectiveLimit !== null
        ? truncateCodePoints(quest.objective, state.questObjectiveLimit)
        : quest.objective;
    const parts: string[] = [`- ${quest.title} (${quest.status}): ${objective}`];
    if (!state.dropQuestStakes && quest.stakes !== undefined) parts.push(`stakes: ${quest.stakes}`);
    if (quest.giverId !== undefined) {
      const giver = npcNameById(snapshot, quest.giverId);
      if (giver) parts.push(`giver: ${giver}`);
    }
    questLines.push(parts.join("; "));
  }
  if (questLines.length > 0) {
    lines.push("Open quests:");
    lines.push(...questLines);
  }
  const keptFacts: string[] = [];
  for (const fact of narratorActiveFacts(snapshot)) {
    if (state.omittedFactIds.has(fact.id)) continue;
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
  const livePressures = snapshot.pressures.filter((pressure) => isLivePressureStatus(pressure.status));
  if (livePressures.length > 0) {
    lines.push("Pressures:");
    for (const pressure of livePressures) {
      if (state.pressureMinimal) {
        const coreConsequence =
          pressure.status === "triggered" ? `; established consequence ${pressure.consequence}` : "";
        lines.push(
          `- ${pressure.name} (${pressure.status}, progress ${pressure.clock.filled}/${pressure.clock.segments}): wants ${pressure.goal}${coreConsequence}`,
        );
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
  const planLines = renderNarratorPlanLines(activePlan, state, pushThreadId, hideMainDetails);
  if (planLines.length > 0) lines.push(...planLines);
  return lines.join("\n");
}

const RESULT_LABELS: Readonly<Record<CheckBand, string>> = Object.freeze({
  critical_success: "Critical success",
  success: "Success",
  miss: "Miss",
  critical_miss: "Critical miss",
});

export function resultLabel(band: CheckBand): string {
  return RESULT_LABELS[band];
}

export function resultText(band: CheckBand, offer: Pick<CheckOffer, "onMiss">): string {
  const label = RESULT_LABELS[band];
  return isMissBand(band) ? `${label}: ${offer.onMiss}` : label;
}

export function outcomeDirection(band: CheckBand): string {
  if (band === "critical_success") {
    return "Achieve the stake within the action the player declared and stop where the player's words stop. Add only a critical benefit perceived or gained without another action: information, timing, or an advantage in plain view. On a search, give a better finding; never use it or move past the declared endpoint. A purpose phrase does not authorize another action; an explicitly declared goal or later action stays in scope. Add no new question, doubt, demand, or threat about what was won. Do not reveal a secret, resolve a quest, invent gear, cancel an established danger, or choose for the player. Information comes from this action in this scene. In your narration, end on the benefit: no recollection, forecast, or words attributed to someone who did not say them on screen.";
  }
  if (band === "success") {
    return "Achieve the stake within the action the player declared. Carry the action through to where the stake is secured, skipping the uneventful steps between, and end there. Stop where the player's words stop: a search for a route ends when the route is found, before the character uses it; a watch, listen, or question ends with what is perceived or learned. A purpose phrase does not authorize another action. An explicitly declared goal or later action stays in scope. Add no new question, doubt, demand, or threat about what was won, and nothing new in the way. No other character moves the player character or chooses for them.";
  }
  if (band === "miss") {
    return "The action does not achieve the stake. On a miss, show the stated miss and nothing worse: add no other loss, revocation or setback. Things the player holds or was granted stay as they are unless the miss names them. This approach is now closed: show what changes because of the miss, so trying the same thing here no longer makes sense. Move the player character elsewhere only if the stated miss says so. End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try. Do not put a new person at the same spot.";
  }
  return "The action does not achieve the stake. On a critical miss, make that same stated miss sharper; add no other loss. This approach is now closed: show what changes because of the miss, so trying the same thing here no longer makes sense. Move the player character elsewhere only if the stated miss says so. End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try. Do not put a new person at the same spot.";
}

export const NARRATOR_AFTERMATH_SUFFIX =
  " Then, if nothing here still needs the player character, cut: say how they leave this place and how much time passes (hours, or days if nothing urgent remains), and end where they are free to act.";
export const NARRATOR_STORY_END_PREFIX =
  "STORY END: This turn ends the story. Show the answer to its central question (";
export const NARRATOR_STORY_END_SUFFIX =
  ") through what happens now and the people it touches. Do not start a new problem or decide the player character's actions.";

export function narratorStoryEndLine(hook: string): string {
  return `${NARRATOR_STORY_END_PREFIX}${hook}${NARRATOR_STORY_END_SUFFIX}`;
}

export function storyEndAftermathDirection(firstSentence: string, hook: string): string {
  return `DIRECTION (story end): ${firstSentence} This ends the story. Show the answer to its central question (${hook}) through the people this choice touched and what it sets in motion. Then, if nothing here still needs the player character, cut forward: say where they go and how much time passes (days are fine), and end on a quiet moment where they are free to act. Do not start a new problem or decide the player character's actions.`;
}
export const NARRATOR_CORNERED_SUFFIX =
  " This is another miss in this scene. End the scene with this miss's stated result: the player character is driven off, taken, or slips away, and the story moves to a later moment. Say briefly how the player character gets there. No ally moves the player character or chooses the way out for them; only the stated miss does. The player character keeps everything already held.";

export const SECURED_STAKE_MAX = 120;
export const NARRATOR_SECURED_MAX_ITEMS = 3;
export const NARRATOR_MISSED_MAX_ITEMS = 2;
export const NARRATOR_SECURED_PREFIX =
  "Secured this chapter (keep; do not take back, devalue, or threaten again unless the player character puts it at risk): ";
export const DECISION_SECURED_PREFIX =
  "Secured this chapter (stay won unless the player character puts them at risk again): ";
export const NARRATOR_MISSED_PREFIX =
  "Missed in this scene (approach closed; if the player repeats it, show it still closed, not success): ";
export const DECISION_MISSED_PREFIX =
  "Missed in this scene (no check on a listed approach unless the action tries a new approach or says what changed): ";

function boundedStakeLine(
  prefix: string,
  items: readonly string[] | null | undefined,
  maxItems: number,
): string {
  if (!items || items.length === 0) return "";
  const bounded: string[] = [];
  for (const item of items) {
    if (bounded.length >= maxItems) break;
    if (typeof item !== "string") continue;
    const text = trimAndTruncateModelText(item, SECURED_STAKE_MAX);
    if (text.length > 0) bounded.push(text);
  }
  if (bounded.length === 0) return "";
  return `${prefix}${bounded.join("; ")}`;
}

export function securedNarratorLine(items: readonly string[] | null | undefined): string {
  return boundedStakeLine(NARRATOR_SECURED_PREFIX, items, NARRATOR_SECURED_MAX_ITEMS);
}

export function securedDecisionLine(items: readonly string[] | null | undefined): string {
  return boundedStakeLine(DECISION_SECURED_PREFIX, items, NARRATOR_SECURED_MAX_ITEMS);
}

export function missedNarratorLine(items: readonly string[] | null | undefined): string {
  return boundedStakeLine(NARRATOR_MISSED_PREFIX, items, NARRATOR_MISSED_MAX_ITEMS);
}

export function missedDecisionLine(items: readonly string[] | null | undefined): string {
  return boundedStakeLine(DECISION_MISSED_PREFIX, items, NARRATOR_MISSED_MAX_ITEMS);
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
  // NPC ids present earlier in the current chapter or in the last 10 story
  // Turns before the parent, including the parent snapshot. The Narrator uses
  // them as the lowest knows tier after named NPCs.
  recentPresentIds?: readonly string[];
  direction?: TurnDirection | null;
  // Stakes from successful checks earlier in the current chapter, newest first.
  // Derived by the server from stored Turns on the active parent path.
  secured?: readonly string[] | null;
  // Miss-band stakes inside the derived current scene window, newest first.
  missed?: readonly string[] | null;
  // True when the current scene window already holds a miss-band check.
  cornered?: boolean;
  // Derived by the server from the active turn chain and plan state.
  openingScenery?: boolean;
}

export const PEOPLE_LINE_MAX_ENTRIES = 4;
export const PUSH_ABSENT_PEOPLE_MAX = 2;
export const PUSH_DIRECTION_TAIL =
  "Show one concrete, perceivable opportunity or sign from this thread. If one of these people has their own reason to act now, they may bring it, and the scene shows that reason. Do not decide the player character's actions.";

// People line: at most four `<name> — <reason>` entries joined by `; `, ending
// with `. `. An empty list produces no line.
export function peopleLineFromEntries(entries: readonly string[]): string {
  const bounded = entries
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, PEOPLE_LINE_MAX_ENTRIES);
  if (bounded.length === 0) return "";
  return `People: ${bounded.join("; ")}. `;
}

function castPeopleEntries(thread: PlanThread): string[] {
  return (thread.cast ?? []).map((entry) => `${entry.name} — ${entry.reason}`);
}

function linkedNpcIdsForThread(thread: PlanThread, snapshot: WorldSnapshot): Set<string> {
  const ids = new Set<string>();
  for (const id of castNpcIdsForThread(thread, snapshot.npcs)) {
    if (id !== null) ids.add(id);
  }
  if (thread.contact !== undefined) {
    for (const npc of snapshot.npcs) {
      if (contactMatchesNpc(thread.contact, npc)) ids.add(npc.id);
    }
  }
  for (const quest of snapshot.quests) {
    if (quest.threadId !== thread.id) continue;
    if (!isOpenQuestStatus(quest.status)) continue;
    if (quest.giverId !== undefined) ids.add(quest.giverId);
    for (const id of quest.involvedIds) ids.add(id);
  }
  return ids;
}

// Push-only absent people: up to two active absent NPCs linked to the thread
// through a cast entry, the thread contact, or an open quest giver or involved
// person. NPCs already in the cast entries, inactive NPCs, and NPCs with
// neither want nor nextAction are skipped. Lowest NPC ID first.
function pushAbsentPeopleEntries(thread: PlanThread, snapshot: WorldSnapshot): string[] {
  const present = new Set(snapshot.scene.presentIds);
  const castNpcIds = new Set<string>();
  for (const id of castNpcIdsForThread(thread, snapshot.npcs)) {
    if (id !== null) castNpcIds.add(id);
  }
  const linked = linkedNpcIdsForThread(thread, snapshot);
  const candidates = snapshot.npcs
    .filter((npc) => {
      if (!linked.has(npc.id)) return false;
      if (present.has(npc.id)) return false;
      if (castNpcIds.has(npc.id)) return false;
      return !isInactiveNpcStatus(npc.status);
    })
    .slice()
    .sort((left, right) => {
      const diff = numericIdSuffix(left.id) - numericIdSuffix(right.id);
      return diff !== 0 ? diff : left.id.localeCompare(right.id);
    });
  const entries: string[] = [];
  for (const npc of candidates) {
    const want = npc.want?.trim() ?? "";
    const nextAction = npc.nextAction?.trim() ?? "";
    if (want.length === 0 && nextAction.length === 0) continue;
    const pieces: string[] = [];
    if (want.length > 0) {
      pieces.push(`wants ${truncateCodePoints(want, PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    if (nextAction.length > 0) {
      pieces.push(`next: ${truncateCodePoints(nextAction, PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    entries.push(`${npc.name} — ${pieces.join("; ")}`);
    if (entries.length >= PUSH_ABSENT_PEOPLE_MAX) break;
  }
  return entries;
}

const CLOSING_DIRECTION_TAIL =
  "The approach has begun. Answer the player's current action first. If play has reached this decisive situation, present it now and stop where the player character must choose or act. Otherwise move the approach forward one concrete step, or delay the decision again when the current action does not reach it. A person, message, pursuit, or consequence may reach the player character only for an established reason; otherwise the decision waits. Never cut, travel, skip time, or move the player character to a planned place just to force this conclusion. The conclusion is not compulsory: refusal, flight, resistance, or escape can change or settle the thread, with consequences driven by the world's own wants. Do not undo an escape or other gain already secured, list the player character's options, or add an unrequested player-character action or decision. If you delay, let later play resume the approach naturally.";
const WORLD_RESOLVES_BODY =
  "Answer the player's current action first. If that action settles this decision, show it and its consequences. Otherwise other people or forces make this decision now, without the player character: do not invent a choice, decision, action, or line for them, and if they are present, they see it happen. Show the consequence in the world. Make the decision a concrete act on this turn: say who acts, in plain words what is decided, and what visibly follows for the player character right here. Do not stop at waiting or tension. Keep it consistent with the player character's last stance.";
export const WORLD_RESOLVES_ENDING =
  " End with the player character where they are. Do not move them, pass time for them, or decide what they do next.";
const TURN_BEAT_TAIL =
  "Show this change of meaning now, where the player character is, through events they perceive. Do not move them or cut forward in time. Do not decide the player character's actions.";
const CONCLUSION_APPROACH_TAIL =
  "Begin the approach to this decisive situation rather than delivering the whole climax because it is due. Answer the player's action first, then show the next perceivable link between this scene and that situation. End where the player can respond. This direction never authorizes a cut, unchosen travel or time skip, or an unrequested player-character action or decision. If the conclusion names another place, do not put the player character there unless their written action takes them there. If that action deliberately reaches or attempts the decision, follow only what it declares and any established result allows. If the player refuses, runs, resists, or pursues something else, honor that: other people may pursue or act without them, and escape may delay or settle the thread. Show why any arriving person is here. Do not list options or choose for the player.";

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
  if (direction.kind === "aftermath") {
    const closeHow = plan.closeHow === null ? "" : plan.closeHow.trim();
    const firstSentence =
      closeHow.length > 0
        ? `The player character settled it: ${closeHow}${/[.!?]$/u.test(closeHow) ? "" : "."}`
        : "The player character just settled the main story.";
    if (isFinalStoryChapter(plan)) {
      return storyEndAftermathDirection(firstSentence, plan.hook);
    }
    return `DIRECTION (aftermath): ${firstSentence} Show one response from the people this choice touched, and what it sets in motion. Do not reopen the decision or decide the player character's actions.${NARRATOR_AFTERMATH_SUFFIX}`;
  }
  if (direction.kind === "new_story") {
    return newStoryDirectionText(plan.opening);
  }
  if (direction.kind === "due") {
    const record =
      direction.recordKind === "fact"
        ? input.snapshot.facts.find((entry) => entry.id === direction.recordId)
        : input.snapshot.quests.find((entry) => entry.id === direction.recordId);
    if (!record || record.due === null) {
      throw new Error("A due direction needs a due record from the parent snapshot.");
    }
    const text =
      direction.recordKind === "fact"
        ? (record as { text: string }).text
        : (record as { title: string }).title;
    return `DIRECTION (due): ${text}, due day ${record.due.day}, ${record.due.part}. Show it coming due now where the player character is: the person it involves arrives or sends word, or the passed time shows a visible effect. Do not decide the player character's actions.`;
  }
  const thread = plan.threads.find((entry) => entry.id === direction.threadId);
  if (direction.kind === "closing") {
    if (!thread) {
      return `DIRECTION: ${CLOSING_DIRECTION_TAIL}`;
    }
    const peopleLine = peopleLineFromEntries(castPeopleEntries(thread));
    return `DIRECTION (thread ${thread.id} — conclusion): ${thread.conclusion}. ${peopleLine}${CLOSING_DIRECTION_TAIL}`;
  }
  if (direction.kind === "world_resolves") {
    if (!thread) {
      return `DIRECTION (world resolves): ${WORLD_RESOLVES_BODY}${WORLD_RESOLVES_ENDING}`;
    }
    return `DIRECTION (thread ${thread.id} — world resolves): ${thread.conclusion}. ${WORLD_RESOLVES_BODY}${WORLD_RESOLVES_ENDING}`;
  }
  if (direction.kind === "main_beat") {
    if (!thread) {
      return direction.beat === "turn"
        ? `DIRECTION: ${TURN_BEAT_TAIL}`
        : `DIRECTION: ${CONCLUSION_APPROACH_TAIL}`;
    }
    const peopleLine = peopleLineFromEntries(castPeopleEntries(thread));
    if (direction.beat === "turn") {
      return `DIRECTION (thread ${thread.id} — turn): ${thread.turn}. ${peopleLine}${TURN_BEAT_TAIL}`;
    }
    return `DIRECTION (thread ${thread.id} — conclusion approach): ${thread.conclusion}. ${peopleLine}${CONCLUSION_APPROACH_TAIL}`;
  }
  if (!thread) {
    return "DIRECTION: Follow the delivered story thread this turn and show one concrete, perceivable opportunity or sign without deciding the player character's actions.";
  }
  const peopleEntries =
    direction.kind === "push"
      ? [...castPeopleEntries(thread), ...pushAbsentPeopleEntries(thread, input.snapshot)]
      : castPeopleEntries(thread);
  const peopleLine = peopleLineFromEntries(peopleEntries);
  const headParts = [
    `DIRECTION (thread ${thread.id}): Lead: ${thread.lead}`,
    ...(thread.contact !== undefined ? [`Contact: ${thread.contact}`] : []),
  ];
  return `${headParts.join(". ")}. ${peopleLine}${PUSH_DIRECTION_TAIL}`;
}

function narratorStoryEndLineFor(input: NarratorPromptInput): string {
  const plan = input.plan ?? input.snapshot.plan;
  if (!isFinalStoryChapter(plan)) return "";
  const direction =
    input.direction ?? (input.pushThreadId ? { kind: "push" as const, threadId: input.pushThreadId } : null);
  const worldResolves = direction?.kind === "world_resolves";
  const hasRoll = input.roll !== undefined && input.roll !== null;
  const hasBackOff = input.backOff !== undefined && input.backOff !== null;
  const resolvesDeferredEnd = plan.pendingChapterEnd !== null && (hasRoll || hasBackOff);
  if (!worldResolves && !resolvesDeferredEnd) return "";
  return narratorStoryEndLine(plan.hook);
}

function narratorResolutionBlock(input: NarratorPromptInput): string {
  const direction = directionBlock(input);
  const appendDirection = (text: string) => (direction ? `${text}\n\n${direction}` : text);
  const withRule = (lines: string[]) => appendDirection([NARRATOR_SECOND_PERSON_RULE, ...lines].join("\n"));
  const codeFedLines = [
    securedNarratorLine(input.secured),
    missedNarratorLine(input.missed),
    narratorStoryEndLineFor(input),
  ].filter((line) => line.length > 0);
  const resultDirection = (band: CheckBand): string =>
    `${outcomeDirection(band)}${input.cornered === true && isMissBand(band) ? NARRATOR_CORNERED_SUFFIX : ""}`;
  const sayReminderLines =
    input.action?.kind === "say"
      ? [
          "The player's words are already shown above your prose; do not write them again, in full or reworded.",
        ]
      : [];
  if (input.roll && input.action) {
    const actionLine = `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`;
    return withRule([
      actionLine,
      ...sayReminderLines,
      `RESULT (established): ${resultText(input.roll.result.band, input.roll.offer)}`,
      `Stake: ${input.roll.offer.stake}`,
      ...codeFedLines,
      `The check was already rolled. Narrate the declared action and this outcome in one turn: the action happens, then this result. ${resultDirection(input.roll.result.band)} Do not mention dice.`,
    ]);
  }
  if (input.roll) {
    return withRule([
      `RESULT (established): ${resultText(input.roll.result.band, input.roll.offer)}`,
      `Stake: ${input.roll.offer.stake}`,
      ...codeFedLines,
      `Narrate the outcome. ${resultDirection(input.roll.result.band)} Do not mention dice.`,
    ]);
  }
  if (input.backOff) {
    const lines = [
      "The player pulls back. Do not resolve the attempt. Show the moment passing and what it changes.",
      `Attempt: ${input.backOff.offer.stake}`,
    ];
    if (input.backOff.offer.onBackOff !== undefined) {
      const cost = input.backOff.offer.onBackOff;
      const sentence = /[.!?]$/u.test(cost) ? cost : `${cost}.`;
      lines.push(`Cost of pulling back (established): ${sentence} Include it.`);
    }
    return withRule([...lines, ...codeFedLines]);
  }
  if (!input.action) return withRule(["Continue the story.", ...codeFedLines]);
  const actionLine = `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`;
  if (input.checkOffer) {
    const lines = [
      `${[actionLine, ...sayReminderLines].join("\n")}\n\nROLL NEEDED: ${input.checkOffer.stake}. Narrate up to the moment it could go either way and stop. Do not say whether it works.`,
    ];
    if (input.checkOffer.backOff === "none") {
      lines.push("The danger is already in motion; the player cannot back away from it.");
    }
    return withRule([...lines, ...codeFedLines]);
  }
  return withRule([actionLine, ...sayReminderLines, ...codeFedLines]);
}

function capNarratorTurnProse(prose: string): string {
  if (codePointLength(prose) <= NARRATOR_TURN_PROSE_CAP) return prose;
  return `${truncateCodePoints(prose, NARRATOR_TURN_PROSE_CAP - 1)}…`;
}

function narratorSortedTurns(input: NarratorPromptInput): NarratorHistoryTurn[] {
  return [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
}

// Prose of the newest full turn in the Narrator prompt (the parent turn).
function narratorNewestTurnProse(sortedTurns: readonly NarratorHistoryTurn[]): string {
  for (let index = sortedTurns.length - 1; index >= 0; index -= 1) {
    const prose = sortedTurns[index]?.prose ?? "";
    if (prose.trim().length > 0) return prose;
  }
  return "";
}

function narratorRecapEntries(
  input: NarratorPromptInput,
  sortedTurns: readonly NarratorHistoryTurn[],
  convertedTurns: number,
): { storyPoint: number; recap: string }[] {
  const entries: { storyPoint: number; recap: string }[] = (input.olderRecaps ?? []).map((entry) => ({
    ...entry,
  }));
  const protectedStart = Math.max(0, sortedTurns.length - NARRATOR_PROTECTED_RECENT_TURNS);
  const convertible = sortedTurns.slice(0, protectedStart);
  const count = Math.min(Math.max(0, convertedTurns), convertible.length);
  for (const turn of convertible.slice(0, count)) {
    if (turn.recap.trim().length > 0) entries.push({ storyPoint: turn.storyPoint, recap: turn.recap });
  }
  entries.sort((a, b) => a.storyPoint - b.storyPoint);
  return entries;
}

function narratorCappedRecaps(
  entries: readonly { storyPoint: number; recap: string }[],
): { storyPoint: number; recap: string }[] {
  if (entries.length <= NARRATOR_RECAP_MAX) return [...entries];
  return entries.slice(entries.length - NARRATOR_RECAP_MAX);
}

function openingNarratorUserContent(
  input: NarratorPromptInput,
  state: NarratorCutState,
  hideMainDetails: boolean,
): string {
  const campaignLines = campaignSection(input.campaign).split("\n");
  const planLines = renderNarratorPlanLines(input.plan ?? null, state, input.pushThreadId, hideMainDetails);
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

function renderNarratorMessages(input: NarratorPromptInput, state: NarratorCutState): PromptMessage[] {
  const hideMainDetails = narratorHidesMainPlanDetails(input);
  if (input.opening) {
    return [
      systemMessage(narratorSystemText(input.campaign)),
      { role: "user", content: openingNarratorUserContent(input, state, hideMainDetails) },
    ];
  }
  const messages: PromptMessage[] = [
    systemMessage(narratorSystemText(input.campaign)),
    { role: "user", content: campaignSection(input.campaign) },
  ];
  const sortedTurns = narratorSortedTurns(input);
  const protectedStart = Math.max(0, sortedTurns.length - NARRATOR_PROTECTED_RECENT_TURNS);
  const protectedTurns = sortedTurns.slice(protectedStart);
  const allRecaps = narratorRecapEntries(input, sortedTurns, state.convertedTurns);
  const cappedRecaps = narratorCappedRecaps(allRecaps);
  const keptRecaps = cappedRecaps.slice(Math.min(state.droppedRecapCount, cappedRecaps.length));
  if (keptRecaps.length > 0) {
    messages.push({
      role: "user",
      content: ["Earlier story recaps:", ...keptRecaps.map((e) => `- ${e.storyPoint}: ${e.recap}`)].join(
        "\n",
      ),
    });
  }
  for (const turn of protectedTurns) {
    if (turn.action) {
      messages.push({
        role: "user",
        content: `PLAYER ACTION (${actionLabel(turn.action.kind)}): ${turn.action.text}`,
      });
    } else if (turn.rollBand) {
      messages.push({
        role: "user",
        content: `RESULT (established): ${resultLabel(turn.rollBand)}`,
      });
    } else if (turn.backOff) {
      messages.push({ role: "user", content: "The player pulled back from the attempt." });
    }
    if (turn.prose.trim().length > 0) {
      const prose = state.cappedTurnStoryPoints.has(turn.storyPoint)
        ? capNarratorTurnProse(turn.prose)
        : turn.prose;
      messages.push({ role: "assistant", content: prose });
    }
  }
  const notes = renderNarratorNotes(
    input.snapshot,
    state,
    input.plan,
    input.pushThreadId,
    input.openingScenery === true,
    input.action?.text ?? "",
    narratorNewestTurnProse(sortedTurns),
    input.recentPresentIds,
    hideMainDetails,
  );
  const carried = input.carriedEvents ?? input.snapshot.carriedEvents;
  const rollMissPressure =
    input.roll && isMissBand(input.roll.result.band)
      ? { offer: input.roll.offer, result: input.roll.result }
      : null;
  const tailLines: string[] = [];
  if (rollMissPressure !== null && rollMissPressure.offer.pressureId !== undefined) {
    const pressure = input.snapshot.pressures.find((entry) => entry.id === rollMissPressure.offer.pressureId);
    if (pressure && (pressure.status === "active" || pressure.status === "dormant")) {
      const segments = pressure.clock.segments;
      const filled = Math.min(segments, pressure.clock.filled + 1);
      tailLines.push(
        `Hidden Miss effect: the clock for pressure ${pressure.name} moves to ${filled}/${segments}.`,
      );
      if (filled === segments)
        tailLines.push(`That pressure triggers with consequence: ${pressure.consequence}`);
    }
  }
  if (input.moveText) {
    tailLines.push(`Optional complication (use it only if the scene has room): ${input.moveText}`);
  }
  for (const event of carried) {
    const text = event.kind === "pressure_triggered" ? event.consequence : event.text;
    tailLines.push(
      `Established offscreen event: This happened offscreen and is established: ${text}. Reveal it or its effects when it fits the scene; do not force it in.`,
    );
  }
  tailLines.push(narratorResolutionBlock(input));
  messages.push({ role: "user", content: `${notes}\n\n${tailLines.join("\n")}` });
  return messages;
}

export function buildNarratorMessages(input: NarratorPromptInput): PromptMessage[] {
  return renderNarratorMessages(input, initialNarratorCutState());
}

function narratorFitSteps(
  input: NarratorPromptInput,
  sortedTurns: readonly NarratorHistoryTurn[],
  present: ReadonlySet<string>,
): { code: string; apply: (state: NarratorCutState) => boolean }[] {
  const snapshot = input.snapshot;
  const activePlan = input.plan ?? snapshot.plan;
  const mainId = mainThreadOf(activePlan)?.id ?? null;
  const hideMainDetails = narratorHidesMainPlanDetails(input);
  const visibleThreads = () => narratorVisiblePlanThreads(activePlan, input.pushThreadId);
  const inactiveAbsentNpcs = snapshot.npcs.filter(
    (npc) => !present.has(npc.id) && isInactiveNpcStatus(npc.status),
  );
  const absentActiveNpcs = snapshot.npcs.filter(
    (npc) => !present.has(npc.id) && !isInactiveNpcStatus(npc.status),
  );
  const openQuests = snapshot.quests.filter((quest) => isOpenQuestStatus(quest.status));
  const convertibleTurns = Math.max(0, sortedTurns.length - NARRATOR_PROTECTED_RECENT_TURNS);
  const protectedTurns = sortedTurns.slice(Math.max(0, sortedTurns.length - NARRATOR_PROTECTED_RECENT_TURNS));
  const olderProtectedTurns = protectedTurns.slice(0, Math.max(0, protectedTurns.length - 1));
  const recapState = (state: NarratorCutState) => {
    const capped = narratorCappedRecaps(narratorRecapEntries(input, sortedTurns, state.convertedTurns));
    const remaining = Math.max(0, capped.length - Math.min(state.droppedRecapCount, capped.length));
    return { capped, remaining };
  };
  const fullNpcs = (state: NarratorCutState) =>
    snapshot.npcs.filter((npc) => narratorNpcMode(npc, present, state) === "full");
  const renderedQuests = (state: NarratorCutState) =>
    openQuests.filter(
      (quest) =>
        !state.omittedQuestIds.has(quest.id) && !(state.omitUntiedOpenQuests && questUntied(quest, present)),
    );
  return [
    {
      code: "narrator:scenery",
      apply: (state) => {
        if (input.opening || input.openingScenery !== true) return false;
        if (state.omitOpeningScenery) return false;
        if (activePlan.opening.trim().length === 0) return false;
        state.omitOpeningScenery = true;
        return true;
      },
    },
    {
      code: "narrator:inactive_npc_stub",
      apply: (state) => {
        if (inactiveAbsentNpcs.length === 0 || state.inactiveNpcMode !== "full") return false;
        state.inactiveNpcMode = "stub";
        return true;
      },
    },
    {
      code: "narrator:inactive_npc_omit",
      apply: (state) => {
        if (inactiveAbsentNpcs.length === 0 || state.inactiveNpcMode !== "stub") return false;
        state.inactiveNpcMode = "omit";
        return true;
      },
    },
    {
      code: "narrator:npc_drop_plans",
      apply: (state) => {
        if (state.dropNpcPlans) return false;
        if (!fullNpcs(state).some((npc) => npc.want !== undefined || npc.nextAction !== undefined)) {
          return false;
        }
        state.dropNpcPlans = true;
        return true;
      },
    },
    {
      code: "narrator:npc_drop_summary",
      apply: (state) => {
        if (state.dropNpcSummary) return false;
        if (!fullNpcs(state).some((npc) => npc.summary !== undefined)) return false;
        state.dropNpcSummary = true;
        return true;
      },
    },
    {
      code: "narrator:plan_sides_floor",
      apply: (state) => {
        if (state.planSidesFloor) return false;
        const hasSide = visibleThreads().some((thread) => !(mainId !== null && thread.id === mainId));
        if (!hasSide) return false;
        state.planSidesFloor = true;
        return true;
      },
    },
    {
      code: "narrator:plan_main_floor",
      apply: (state) => {
        if (state.planMainFloor) return false;
        const main = visibleThreads().find((thread) => mainId !== null && thread.id === mainId);
        if (!main) return false;
        const hasTurnOrConclusion =
          main.stage === "turned" || main.stage === "finale" || main.conclusionDeliveredAct > 0;
        const hasDetail = hideMainDetails
          ? hasTurnOrConclusion
          : main.contact !== undefined || main.secret.length > 0 || hasTurnOrConclusion;
        if (!hasDetail) return false;
        state.planMainFloor = true;
        return true;
      },
    },
    {
      code: "narrator:pressure_minimal",
      apply: (state) => {
        if (state.pressureMinimal) return false;
        if (!snapshot.pressures.some((pressure) => isLivePressureStatus(pressure.status))) return false;
        state.pressureMinimal = true;
        return true;
      },
    },
    {
      code: "narrator:omit_scene_fact",
      apply: (state) => {
        const next = narratorSceneFacts(snapshot).find((fact) => !state.omittedFactIds.has(fact.id));
        if (!next) return false;
        state.omittedFactIds.add(next.id);
        return true;
      },
    },
    {
      code: "narrator:turn_to_recap",
      apply: (state) => {
        if (state.convertedTurns >= convertibleTurns) return false;
        state.convertedTurns += 1;
        return true;
      },
    },
    {
      code: "narrator:drop_recap",
      apply: (state) => {
        if (recapState(state).remaining <= NARRATOR_RECAP_FLOOR) return false;
        state.droppedRecapCount += 1;
        return true;
      },
    },
    {
      code: "narrator:quest_drop_stakes",
      apply: (state) => {
        if (state.dropQuestStakes) return false;
        if (!renderedQuests(state).some((quest) => quest.stakes !== undefined)) return false;
        state.dropQuestStakes = true;
        return true;
      },
    },
    {
      code: "narrator:quest_objectives_120",
      apply: (state) => {
        if (state.questObjectiveLimit !== null) return false;
        if (!renderedQuests(state).some((quest) => codePointLength(quest.objective) > 120)) return false;
        state.questObjectiveLimit = 120;
        return true;
      },
    },
    {
      code: "narrator:quest_omit_offered",
      apply: (state) => {
        const next = renderedQuests(state).find((quest) => quest.status === "offered");
        if (!next) return false;
        state.omittedQuestIds.add(next.id);
        return true;
      },
    },
    {
      code: "narrator:quest_omit_untied",
      apply: (state) => {
        if (state.omitUntiedOpenQuests) return false;
        if (!renderedQuests(state).some((quest) => questUntied(quest, present))) return false;
        state.omitUntiedOpenQuests = true;
        return true;
      },
    },
    {
      code: "narrator:absent_npc_compact",
      apply: (state) => {
        const next = absentActiveNpcs.find(
          (npc) => !state.omittedAbsentNpcIds.has(npc.id) && !state.compactedAbsentNpcIds.has(npc.id),
        );
        if (!next) return false;
        state.compactedAbsentNpcIds.add(next.id);
        return true;
      },
    },
    {
      code: "narrator:absent_npc_omit",
      apply: (state) => {
        const next = absentActiveNpcs.find(
          (npc) => state.compactedAbsentNpcIds.has(npc.id) && !state.omittedAbsentNpcIds.has(npc.id),
        );
        if (!next) return false;
        state.omittedAbsentNpcIds.add(next.id);
        return true;
      },
    },
    {
      code: "narrator:omit_lasting_fact",
      apply: (state) => {
        const remaining = narratorLastingFacts(snapshot).filter((fact) => !state.omittedFactIds.has(fact.id));
        if (remaining.length === 0) return false;
        const next = remaining.find((fact) => !factAboutPlayerOrPresentNpc(fact, present)) ?? remaining[0];
        if (!next) return false;
        state.omittedFactIds.add(next.id);
        return true;
      },
    },
    {
      code: "narrator:drop_recap",
      apply: (state) => {
        if (recapState(state).remaining <= 0) return false;
        state.droppedRecapCount += 1;
        return true;
      },
    },
    {
      code: "narrator:turn_prose_cap",
      apply: (state) => {
        for (const turn of olderProtectedTurns) {
          if (state.cappedTurnStoryPoints.has(turn.storyPoint)) continue;
          if (codePointLength(turn.prose) <= NARRATOR_TURN_PROSE_CAP) continue;
          state.cappedTurnStoryPoints.add(turn.storyPoint);
          return true;
        }
        return false;
      },
    },
  ];
}

// Narrator fit. Every step runs only while the prompt is over the model's
// token budget, one bounded step per pass, in the documented order:
// scenery, inactive absent NPCs, NPC plans and summary, plan
// detail, pressures, scene facts, the 4th recent turn, recaps down to the
// floor, quests, absent active NPCs, lasting facts, remaining recaps, and the
// older protected turn prose cap. Never cut: the system message, every setup
// field, the scene line and present people (role, look, speech), the Carrying
// line after the opening, the newest turn (and the older protected turns until
// the last step), the plan floor (main title, plus main lead when main detail
// is shown), live pressures in core form, and the final block. On the opening,
// the opening location block and plan.opening stay.
export function fitNarratorMessages(
  input: NarratorPromptInput,
  maxTokens: number = UNKNOWN_PROMPT_TOKEN_BUDGET,
): PromptFitResult {
  const state = initialNarratorCutState();
  const sortedTurns = narratorSortedTurns(input);
  const present = new Set(input.snapshot.scene.presentIds);
  const steps = narratorFitSteps(input, sortedTurns, present);
  const result = fitPromptBySteps({
    state,
    render: (current) => renderNarratorMessages(input, current),
    maxTokens,
    steps,
  });
  const recapTotal = narratorRecapEntries(input, sortedTurns, state.convertedTurns).length;
  if (recapTotal > NARRATOR_RECAP_MAX) result.cuts.unshift("narrator:recap_cap");
  return result;
}

// ---------------------------------------------------------------------------
// Side prompts: Check decision and Records

export interface DecisionPromptInput {
  kind: "decision";
  campaign: Campaign;
  snapshot: WorldSnapshot;
  recentTurns: readonly {
    storyPoint: number;
    action?: { kind: TurnActActionKind; text: string } | null;
    prose: string;
  }[];
  action: { kind: TurnActActionKind; text: string };
  // Stakes from success-band checks earlier in the current chapter, newest first.
  secured?: readonly string[] | null;
  // Miss-band stakes inside the derived current scene window, newest first.
  missed?: readonly string[] | null;
}

export interface RecordsPromptInput {
  kind: "records";
  campaign: Campaign;
  snapshot: WorldSnapshot;
  opening: boolean;
  prose: string;
  // Prose of the parent turn, used only for re-entry knows matching.
  parentProse?: string;
  action?: { kind: TurnActActionKind; text: string } | null;
  roll?: { offer: CheckOffer; result: CheckResult } | null;
  backOff?: { offer: CheckOffer } | null;
  moveText?: string | null;
  openingPlan?: string;
  plan?: WorldPlan | null;
  checkPending?: boolean;
  rollInAct?: boolean;
  // Non-durable: this turn's direction starts the finale from turned.
  finaleStarting?: boolean;
}

export type SidePromptInput = DecisionPromptInput | RecordsPromptInput;

function decisionTraitsLine(traits: CampaignTraits | null): string {
  return traitsPromptLine(traits);
}

function renderDecisionMessages(input: DecisionPromptInput, state: SideCutState): PromptMessage[] {
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const keptTurns = sortedTurns.slice(Math.max(0, sortedTurns.length - state.decisionTurnsKept));
  const records = renderSideNotes(input.snapshot, state, { mode: "decision" });
  const proseLines: string[] = [];
  for (const turn of keptTurns) {
    const lines = [`Turn ${turn.storyPoint}:`];
    if (turn.action) {
      lines.push(`PLAYER ACTION (${actionLabel(turn.action.kind)}): ${turn.action.text}`);
    }
    lines.push(turn.prose);
    proseLines.push(lines.join("\n"));
  }
  const finalSections = [
    records,
    decisionTraitsLine(input.campaign.traits),
    ...[securedDecisionLine(input.secured), missedDecisionLine(input.missed)].filter(
      (line) => line.length > 0,
    ),
    ...(proseLines.length > 0 ? [`Recent turns:\n${proseLines.join("\n\n")}`] : []),
    `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`,
  ];
  return [
    systemMessage(DECISION_SYSTEM_TEXT),
    { role: "user", content: campaignSection(input.campaign, sideSetupView(state)) },
    { role: "user", content: finalSections.join("\n\n") },
  ];
}

function renderRecordsMessages(input: RecordsPromptInput, state: SideCutState): PromptMessage[] {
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
      actionText: input.action?.text ?? "",
      parentProse: input.parentProse ?? "",
      finaleStarting: input.finaleStarting === true,
    });
    const recordsPlan = input.plan ?? input.snapshot.plan;
    const mainInFinale = mainThreadOf(recordsPlan)?.stage === "finale" || input.finaleStarting === true;
    const closedThreadLine = mainInFinale
      ? `${RECORDS_CLOSED_THREAD_LINE}${RECORDS_FINALE_HOW_SENTENCE}`
      : RECORDS_CLOSED_THREAD_LINE_PRE_APPROACH;
    sections.push(`${recordsText}\n${closedThreadLine}`);
  }
  const facts: string[] = [];
  if (input.opening) {
    facts.push("Turn type: opening");
  } else {
    facts.push(
      `Turn type: ${input.rollInAct === true ? "act" : input.roll ? "roll" : input.backOff ? "back off" : "act"}`,
    );
  }
  if (input.action) {
    facts.push(`Player action (${actionLabel(input.action.kind)}): ${input.action.text}`);
  }
  if (input.roll) {
    facts.push(
      `Resolved check: ${resultText(input.roll.result.band, input.roll.offer)}. Stake: ${input.roll.offer.stake}`,
    );
    facts.push("Suggest Ideas for what happens next as usual.");
  } else if (input.backOff) {
    facts.push(`The player backed off from the check. Stake: ${input.backOff.offer.stake}`);
    if (input.backOff.offer.onBackOff !== undefined) {
      facts.push(`Cost of pulling back (established): ${input.backOff.offer.onBackOff}`);
    }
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
    { role: "user", content: campaignSection(input.campaign, sideSetupView(state)) },
    { role: "user", content: sections.join("\n\n") },
  ];
}

function renderSideMessages(input: SidePromptInput, state: SideCutState): PromptMessage[] {
  return input.kind === "decision"
    ? renderDecisionMessages(input, state)
    : renderRecordsMessages(input, state);
}

export function buildDecisionMessages(input: DecisionPromptInput): PromptMessage[] {
  return renderDecisionMessages(input, initialSideCutState());
}

export function buildRecordsMessages(input: RecordsPromptInput): PromptMessage[] {
  return renderRecordsMessages(input, initialSideCutState());
}

export interface SideFitOptions {
  maxTokens?: number;
  repair?: { previousOutput: string; formatErrors: ValidationIssue[] };
}

function advanceSideCut(
  input: SidePromptInput,
  state: SideCutState,
  present: ReadonlySet<string>,
): string | null {
  if (!state.omitStyleText) {
    state.omitStyleText = true;
    return "side:omit_style_text";
  }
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
      input.snapshot.quests.some((quest) => isClosedQuestStatus(quest.status)) ||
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
  // Records protects due facts in this early phase: only facts with no due
  // time drop here. Decision keeps the original snapshot order for every
  // active fact, so its output and cuts stay unchanged.
  const earlyFact = activeFacts.find(
    (fact) => !state.omittedFactIds.has(fact.id) && (input.kind !== "records" || fact.due === null),
  );
  if (earlyFact) {
    state.omittedFactIds.add(earlyFact.id);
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
  if (state.questObjectiveLimit === null) {
    state.questObjectiveLimit = 120;
    return "side:cut_objectives_120";
  }
  // Late Records phase: the remaining active facts, due facts included, drop
  // here one at a time, oldest first, each with its own cut code. Decision
  // never reaches this phase.
  if (input.kind === "records") {
    const lateFact = activeFacts.find((fact) => !state.omittedFactIds.has(fact.id));
    if (lateFact) {
      state.omittedFactIds.add(lateFact.id);
      return "side:omit_due_fact";
    }
  }
  if (!state.dropQuestLinks) {
    state.dropQuestLinks = true;
    return "side:drop_quest_links";
  }
  if (!state.omitUntiedOpenQuests) {
    state.omitUntiedOpenQuests = true;
    return "side:omit_untied_quests";
  }
  return null;
}

// Side-prompt fit order for the Check decision and Records calls, including
// their one repair turn. Every step runs only while the prompt is over the
// records model's token budget:
// 1. Omit the style fields: writing directions and tone.
// 2. Decision only: drop the older of the 2 prose Turns, then the newer.
// 3. Inactive NPCs: stub, then omit (present NPCs keep at least ID, name, and
//    knows).
// 4. Omit closed quests and closed facts.
// 5. Drop active-record detail: NPC summary, look, speech, want, next action;
//    quest stakes.
// 6. Pressures keep ID, name, and goal.
// 7. Omit active facts oldest first, then omit NPCs not present; present NPCs
//    keep only ID, name, and knows. Records omits only facts with no due time
//    in this phase, so due facts stay visible longer.
// 8. Cut open-quest objectives to 120 code points.
// 9. Records only: omit the remaining active facts, due facts included, oldest
//    first, each with the side:omit_due_fact code.
// 10. Drop quest giver and involved lists.
// 11. Omit open quests whose giver or involved NPCs are not present.
// Present-NPC and named-NPC knows text is never cut here. It is capped at
// 1,000 code points before this ladder runs. Named absent NPCs drop oldest
// items first, then present NPCs. Omitted named NPCs keep a short knows line.
// The Narrator also shows recent-present NPCs at the lowest cap tier.
// Never cut: system message (unit-tested caps in PROMPT_SYSTEM_CAPS),
// title, premise, player name, full player description, content boundaries,
// the scene line with time and present IDs, the Carrying line, present and
// named NPC knows text, pressures as ID/name/goal, tied quests as
// ID/title/status/120-code-point objective, the action or Roll and Back off
// facts, and for Records the prose, complication, and opening plan. Repairs
// include the previous output cut to 4000 characters
// (Records) or 1000 (decision) and at most 20 error lines. If a side prompt
// still does not fit, the decision plays without a roll with its notice, and
// Records takes the prose-only fallback. Prose is never lost.
export function fitSideMessages(input: SidePromptInput, options: SideFitOptions): PromptFitResult {
  const maxTokens = options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET;
  const state = initialSideCutState();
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
  let tokens = estimatePromptTokens(messages);
  while (tokens > maxTokens) {
    const step = advanceSideCut(input, state, present);
    if (step === null) break;
    cuts.push(step);
    messages = build();
    tokens = estimatePromptTokens(messages);
  }
  const characters = promptCharactersOf(messages);
  if (tokens > maxTokens) {
    return {
      ok: false,
      code: FAILURE_CODES.promptCapacity,
      tokens,
      maxTokens,
      characters,
      cuts,
    };
  }
  return { ok: true, messages, tokens, maxTokens, characters, cuts };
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
