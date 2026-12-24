import { codePointLength, truncateCodePoints } from "./canonical.ts";
import type { Campaign } from "./campaign.ts";
import type { ValidationIssue } from "./issues.ts";
import { PITCH_LIMITS, type FactKind, type QuestStatus, type TurnActActionKind } from "./limits.ts";
import {
  CHILD_SAFETY_RULE,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
  fitPromptBySteps,
  type PromptFitResult,
  type PromptFitStep,
  type PromptMessage,
} from "./prompt-base.ts";
import { campaignSection, repairTurn, type RepairKind, type SetupView } from "./prompt-shared.ts";
import { castNpcIdsForThread } from "./cast.ts";
import type { ReplanTrigger } from "./plan.ts";
import { GUIDED_LIMITS, type GuidedCharacter, type GuidedProposal, type GuidedSelection } from "./setup.ts";
import { traitsPromptLine } from "./traits.ts";
import {
  carryingLine,
  formatWorldTime,
  isInactiveNpcStatus,
  storyChapterOf,
  type PlanThread,
  type WorldPlan,
  type WorldTime,
} from "./world.ts";

// M3 prompt builders: Plan, Replan, Pitch, Guided Propose, and Guided Refine.
// Every builder measures actual JavaScript UTF-16 .length and shares the
// deterministic cut engine from prompt-base.

export const PLAN_SYSTEM_TEXT = [
  "You create a hidden story plan for a solo tabletop role-playing campaign. Return one JSON object only. Do not write story prose or Markdown fences. Honor the saved Story pitch and campaign setup.",
  "",
  'Shape: {"hook":string,"opening":string,"threads":[{"title":string,"objective":string,"lead":string,"contact"?:string,"secret":string,"turn":string,"conclusion":string,"cast"?:[{"name":string,"reason":string,"npcId"?:string}]}],"pressures":[{"name":string,"goal":string,"sign":string,"consequence":string,"moves":[string,string,string,string]}],"traits"?:{"strengths":[string],"weakness"?:string},"storyChapters"?:number}',
  "",
  "- hook is two or three sentences; opening is one short paragraph. hook is hidden GM truth: the story's central question and its answer, which the final chapter's conclusion reveals. opening is exactly one situation: the exact spot where the player character is when play starts, somewhere they would plausibly be (lodging, a queue, a stall, their own work, a meal), the concrete reason they are at that spot, taken from the setup or pitch and not only why they came to the town, and the first sign of the main thread that they can see or hear from there. The sign is at a distance or passing by. Any offer or item the pitch promises comes later, when the player approaches; nobody makes it or hands it over in the opening. Do not add other hooks. Keep every place name the Story pitch uses (town, region, landmarks) and set the opening there when the pitch names it; never rename a place the pitch already names.",
  "- threads has 1 to 3 ordered entries. The first thread is the main thread and the strongest. title is a short phrase; objective, lead, turn, and conclusion are one or two sentences each; contact is a name and role; secret is two or three sentences.",
  "- Titles and objectives are player-safe plain descriptions or names already in setup or pitch. Put new names only in the hidden lead and contact fields.",
  "- Every new or revised thread states the player character's personal stake in its objective, drawn from the setup (background, goals, ties): something the player character wants, owes, fears, or lost.",
  "- Each lead is a concrete person, place, notice, or object. Each secret is an answer, not another question. Each turn follows from that secret and changes what the thread means or what the player can do. Each conclusion is a decisive situation with at least two outcomes the player chooses between, and it never fixes a winner.",
  '- Worked example: secret "The harbourmaster moved the harbor lamp to hide a second channel." turn "The lamp burns on the old reef, so the chart everyone trusts is false." conclusion "The harbourmaster offers to guide your boat through the second channel if you leave the reef light dark."',
  "- pressures has zero or one entry. Its name is a short phrase; goal, sign, and consequence are one or two sentences; moves has four escalating one-sentence strings.",
  "- A pressure is a world force, not a player-character trait. Its moves never restate the player character's location.",
  "- A pressure's sign, moves, and consequence say what it does, never what it knows; none is only that someone watches or asks. A move happens away from the player character and takes time.",
  "- traits (opening only): {strengths:[2-3 short labels], weakness?} from the player description only, such as charm, stealth, trickery. No numbers.",
  "- cast: 0-3 people per thread who drive its turn or conclusion, {name, reason, npcId?}: reason says where they are in this stretch of the story and why. Reuse a listed person before inventing one. The conclusion is a situation, not a place.",
  "- storyChapters: 2 to 4, the chapter in which the hook is answered. The main thread's turn and conclusion are the road to that answer; later chapters pay it off and do not deepen it.",
  "- Do not create NPCs, quests, ids, clocks, dice, or prose.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const REPLAN_SYSTEM_TEXT = [
  "You revise the hidden live thread set for a solo tabletop role-playing campaign at the start of a fresh act. Return one JSON object only. Do not write story or Markdown fences. Do not edit the hook, opening, or pressure.",
  "",
  'Shape: {"threads":[{"id"?:string,"title":string,"objective":string,"lead":string,"contact"?:string,"secret"?:string,"turn"?:string,"conclusion"?:string,"cast"?:[{"name":string,"reason":string,"npcId"?:string}]}]}',
  "",
  "- Return 1 to 3 ordered live threads. Existing ids keep or revise those threads. An omitted contact, secret, turn, or conclusion preserves the old value.",
  "- A new thread has no id and needs title, objective, lead, secret, turn, and conclusion. title is a short phrase; objective, lead, turn, and conclusion are one or two sentences each; contact is a name and role; secret is two or three sentences.",
  "- Each secret is an answer, not another question. Each turn follows from that secret and changes what the thread means or what the player can do. Each conclusion is a decisive situation with at least two outcomes the player chooses between, and it never fixes a winner.",
  '- Worked example: secret "The harbourmaster moved the harbor lamp to hide a second channel." turn "The lamp burns on the old reef, so the chart everyone trusts is false." conclusion "The harbourmaster offers to guide your boat through the second channel if you leave the reef light dark."',
  "- Use recent recaps and actions to follow the player's interest. Preserve established secrets and events.",
  "- Keep the existing main thread first. Its title, secret, turn, and conclusion stay unchanged. Retain every in-play side thread; an omitted side is restored.",
  "- Only the main thread's secret adds an answer toward the hook. No secret may show that a win of the player character in this or the last chapter was someone else's plan or not needed, or turn a trusted person without a clue already in play.",
  "- Never write a lead, turn, or conclusion in which a person asks for or lacks what the input says they know.",
  "- When the eligibility reason is cold, retain by id every protected thread listed in the input.",
  "- cast: 0-3 people per thread who drive its turn or conclusion, {name, reason, npcId?}: reason says where they are in this stretch of the story and why. Reuse a listed person before inventing one. The conclusion is a situation, not a place.",
  "- Keep titles and objectives player-safe. Hidden truth stays in secret, turn, and conclusion.",
  "- Every new or revised thread states the player character's personal stake in its objective, drawn from the setup (background, goals, ties): something the player character wants, owes, fears, or lost.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const CHAPTER_REPLAN_SYSTEM_TEXT = [
  "You begin the next chapter of a solo tabletop role-playing campaign at the start of a fresh act. Return one JSON object only. Do not write story or Markdown fences. Do not edit the opening.",
  "",
  'Shape: {"hook"?:string,"threads":[{"id"?:string,"title":string,"objective":string,"lead":string,"contact"?:string,"secret":string,"turn":string,"conclusion":string,"cast"?:[{"name":string,"reason":string,"npcId"?:string}]}],"pressures":[{"name":string,"goal":string,"sign":string,"consequence":string,"moves":[string,string,string,string]}],"dropped"?:[{"id":string,"outcome":string}]}',
  "",
  "- threads has 1 to 3 ordered entries. The first thread is the new main and needs title, objective, lead, secret, turn, and conclusion. To reuse an in-play side thread, return its id first; it restarts at the open stage.",
  "- Later entries keep, revise, or add side threads. For an existing later entry, an id may omit any field. An omitted or empty field keeps the old value, and an id-only entry keeps the thread's text. A new side thread needs title, objective, lead, secret, turn, and conclusion.",
  "- title is a short phrase; objective, lead, turn, and conclusion are one or two sentences each; contact is a name and role; secret is two or three sentences.",
  "- Each secret is an answer, not another question. Each turn follows from that secret and changes what the thread means or what the player can do. Each conclusion is a decisive situation with at least two outcomes the player chooses between, and it never fixes a winner.",
  '- Worked example: secret "The harbourmaster moved the harbor lamp to hide a second channel." turn "The lamp burns on the old reef, so the chart everyone trusts is false." conclusion "The harbourmaster offers to guide your boat through the second channel if you leave the reef light dark."',
  "- Grow the next chapter from the closing prose, recap, and chapter NPCs. Its main thread covers the next part of the story (a place or a day), not the next minutes. Choose stakes that fit what the player did.",
  "- hook (optional): rewrite it as the current truth: what is answered, what is still open, and only times still ahead. Keep it to two or three sentences; drop settled parts. Never add an open question the old hook did not have. Omit it to keep the hook.",
  "- Only the main thread's secret adds an answer toward the hook. No secret may show that a win of the player character in this or the last chapter was someone else's plan or not needed, or turn a trusted person without a clue already in play.",
  "- Never write a lead, turn, or conclusion in which a person asks for or lacks what the input says they know.",
  "- To end an in-play side thread, list it in dropped with a one-sentence, player-safe outcome. An omitted side thread closes with no outcome.",
  "- The new main thread is a different problem that grows from the consequence of the last decision, not the open decision of the closing scene.",
  "- pressures has zero or one entry. Its name is a short phrase; goal, sign, and consequence are one or two sentences; moves has four escalating one-sentence strings. Give one new pressure, or omit it when the chapter has no new pressure.",
  "- A pressure is a world force, not a player-character trait. Its moves never restate the player character's location.",
  "- A pressure's sign, moves, and consequence say what it does, never what it knows; none is only that someone watches or asks. A move happens away from the player character and takes time.",
  "- Keep titles and objectives player-safe. Hidden truth stays in secret, turn, and conclusion.",
  "- Every new or revised thread states the player character's personal stake in its objective, drawn from the setup (background, goals, ties): something the player character wants, owes, fears, or lost.",
  "- cast: 0-3 people per thread who drive its turn or conclusion, {name, reason, npcId?}: reason says where they are in this stretch of the story and why. Reuse a listed person before inventing one. The conclusion is a situation, not a place.",
  "- Do not create NPCs, quests, ids, clocks, dice, or prose.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

// Story Plan system text: the Plan text without its trailing child-safety
// line, then the NEW STORY block, then the one child-safety rule last.
export const STORY_PLAN_SYSTEM_BLOCK = [
  "NEW STORY",
  "- The last story is complete. Return a new hook, opening, threads, pressures, and storyChapters for a new story in the same world with the same player character. Omit traits.",
  "- Where this block differs from the rules above, follow this block. This includes the opening and title rules: titles may use names the player already knows.",
  "- Grow it from the current scene, people with open business, loose ends, and the player's current action. Do not reopen the answered hook; the new main thread is a different problem.",
  "- opening is where the player character is after the current action, and the first sign of the new main thread they can see or hear from there. It never overrides the current action.",
  "- The player character stays where the current action leaves them; the opening never moves them elsewhere.",
  "- Reuse listed people before inventing new ones. Never write a lead, turn, or conclusion in which a person asks for or lacks what the input says they know. Open quests carry over.",
  '- Add "dropped":[{"id":string,"outcome":string}] with one entry for each listed old side thread: a one-sentence, player-safe outcome. Every old thread closes.',
].join("\n");

const PLAN_SAFETY_SUFFIX = `\n\n${CHILD_SAFETY_RULE}`;
const PLAN_SYSTEM_CORE = PLAN_SYSTEM_TEXT.endsWith(PLAN_SAFETY_SUFFIX)
  ? PLAN_SYSTEM_TEXT.slice(0, PLAN_SYSTEM_TEXT.length - PLAN_SAFETY_SUFFIX.length)
  : PLAN_SYSTEM_TEXT;

export const STORY_PLAN_SYSTEM_TEXT = `${PLAN_SYSTEM_CORE}\n\n${STORY_PLAN_SYSTEM_BLOCK}${PLAN_SAFETY_SUFFIX}`;

export const PITCH_SYSTEM_TEXT = [
  "You write one player-safe Story pitch for a solo tabletop role-playing campaign. Return one JSON object only. Do not write story prose or Markdown fences.",
  "",
  'Shape: {"start":string,"hook":string,"play":string,"directions":[string,string]}',
  "",
  "- Each part is two or three sentences. directions holds two or three short strings.",
  "- A pitch covers the start, the visible hook, the intended experience, and two or three disparate, choosable directions.",
  "- Include no campaign secrets, hidden plans, or story prose.",
  "- Respect the content boundaries. Do not restate them or the safety rule in the pitch.",
  "- When a previous pitch and feedback are present, keep what works and change what the feedback asks.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const GUIDED_SYSTEM_TEXT = [
  "You help the player prepare a solo tabletop role-playing campaign. Return one JSON object only. Never propose a Story pitch, a hidden plan, or content boundaries.",
  "",
  'Shape: {"fields"?:{"title"?:string,"premise"?:string,"tone"?:string,"writingDirections"?:string,"playerName"?:string,"playerDescription"?:string},"characters":[{"name":string,"description":string,"hook":string,"drive":string}],"yourHook"?:string,"questions":[{"text":string,"options":[string,string,string]}]}',
  "",
  "- Suggest permitted setup fields from the setting and desired experience. Give 3 to 4 characters. Each name is a name only; description is one short paragraph; hook is one or two sentences; drive is one sentence. yourHook is optional, one or two sentences.",
  "- Give 2 to 3 questions about the player character's personality and morals. Each question is one sentence and has three options of one sentence each; free text is always available.",
  "- Preserve user fields and chosen values unless the request asks to change them. Never propose content boundaries, a pitch, a plan, or story prose.",
  "- In Refine, use the selected character, all answers, and feedback to revise the proposal.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export interface SetupCutState {
  omitWritingDirections: boolean;
  premiseLimit: number | null;
  toneLimit: number | null;
  playerDescriptionLimit: number | null;
  omitPremiseAndDescription: boolean;
}

function initialSetupCut(): SetupCutState {
  return {
    omitWritingDirections: false,
    premiseLimit: null,
    toneLimit: null,
    playerDescriptionLimit: null,
    omitPremiseAndDescription: false,
  };
}

function setupViewFromCut(cut: SetupCutState): SetupView {
  return {
    omitWritingDirections: cut.omitWritingDirections,
    premiseLimit: cut.omitPremiseAndDescription ? 0 : cut.premiseLimit,
    toneLimit: cut.toneLimit,
    playerDescriptionLimit: cut.omitPremiseAndDescription ? 0 : cut.playerDescriptionLimit,
    omitPremiseAndDescription: cut.omitPremiseAndDescription,
  };
}

function setupCutSteps<T extends { cut: SetupCutState }>(
  prefix: string,
  includeOmit: boolean,
  includeTone: boolean,
  includeWritingDirections: boolean,
): PromptFitStep<T>[] {
  const steps: PromptFitStep<T>[] = [];
  if (includeWritingDirections) {
    steps.push({
      code: `${prefix}:omit_writing_directions`,
      apply: (state) => {
        if (state.cut.omitWritingDirections) return false;
        state.cut.omitWritingDirections = true;
        return true;
      },
    });
  }
  steps.push({
    code: `${prefix}:compact_setup_1000`,
    apply: (state) => {
      if (state.cut.omitPremiseAndDescription) return false;
      if (state.cut.premiseLimit === 300 || state.cut.premiseLimit === 1000) return false;
      state.cut.premiseLimit = 1000;
      state.cut.playerDescriptionLimit = 1000;
      if (includeTone) state.cut.toneLimit = 300;
      return true;
    },
  });
  steps.push({
    code: `${prefix}:compact_setup_300`,
    apply: (state) => {
      if (state.cut.omitPremiseAndDescription) return false;
      if (state.cut.premiseLimit === 300) return false;
      state.cut.premiseLimit = 300;
      state.cut.playerDescriptionLimit = 300;
      if (includeTone) state.cut.toneLimit = 300;
      return true;
    },
  });
  if (includeOmit) {
    steps.push({
      code: `${prefix}:omit_description`,
      apply: (state) => {
        if (state.cut.omitPremiseAndDescription) return false;
        state.cut.omitPremiseAndDescription = true;
        return true;
      },
    });
  }
  return steps;
}

export interface PromptBuildOptions {
  maxTokens?: number;
  repair?: { previousOutput: string; formatErrors: ValidationIssue[] };
}

function appendRepair(
  messages: PromptMessage[],
  kind: RepairKind,
  repair: PromptBuildOptions["repair"],
): PromptMessage[] {
  if (!repair) return messages;
  return [...messages, repairTurn(kind, repair.previousOutput, repair.formatErrors)];
}

export interface PlanPromptInput {
  campaign: Campaign;
  pitch: string;
}

interface PlanState {
  cut: SetupCutState;
  repair?: PromptBuildOptions["repair"];
}

function renderPlanMessages(input: PlanPromptInput, state: PlanState): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: PLAN_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
    { role: "user", content: `Saved Story pitch:\n${input.pitch}` },
  ];
  return appendRepair(messages, "plan", state.repair);
}

export function buildPlanMessages(input: PlanPromptInput): PromptMessage[] {
  return renderPlanMessages(input, { cut: initialSetupCut() });
}

export function fitPlanMessages(input: PlanPromptInput, options: PromptBuildOptions = {}): PromptFitResult {
  const state: PlanState = { cut: initialSetupCut(), ...(options.repair ? { repair: options.repair } : {}) };
  const steps = setupCutSteps<PlanState>("plan", true, false, true);
  const result = fitPromptBySteps({
    state,
    render: (current) => renderPlanMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
  return result;
}

export interface ReplanPromptPresent {
  id: string;
  name?: string | null;
}

export interface KnowsPromptNpc {
  id: string;
  name?: string | null;
  status?: string;
  role?: string | null;
  knownToPlayer?: boolean;
  knows?: readonly string[];
  want?: string | null;
  nextAction?: string | null;
}

export const PLAN_KNOWS_SECTION_HEADER = "What people know (from records):";
export const PLAN_KNOWS_MAX_NPCS = 8;
export const PLAN_KNOWS_MAX_CODE_POINTS = 2000;

function npcNumericId(id: string): number {
  const value = Number(id.slice(id.lastIndexOf(":") + 1));
  return Number.isFinite(value) ? value : 0;
}

// Order: present NPCs first, then NPCs named in a thread contact, then the
// highest NPC id. Only NPCs with a knows list appear. Every selected NPC keeps
// at least its newest item while the whole section fits in 2,000 code points.
// Over the cap, the oldest items drop in turn from each selected list, like
// capKnowsLists. If one item each still does not fit, the lowest-priority
// NPCs drop from the end of the selected order.
function renderPlanKnowsSection(
  npcs: readonly KnowsPromptNpc[] | undefined,
  presentIds: readonly string[],
  threads: readonly PlanThread[],
  omitKnows: boolean,
): string[] {
  if (omitKnows || !npcs) return [];
  const present = new Set(presentIds);
  const contacts = threads
    .map((thread) => thread.contact?.trim().toLowerCase() ?? "")
    .filter((entry) => entry.length > 0);
  const castNpcIds = new Set<string>();
  for (const thread of threads) {
    for (const id of castNpcIdsForThread(thread, npcs)) {
      if (id !== null) castNpcIds.add(id.toLowerCase());
    }
  }
  const contactMatch = (npc: KnowsPromptNpc): boolean => {
    const id = npc.id.toLowerCase();
    if (castNpcIds.has(id)) return true;
    const name = npc.name?.trim().toLowerCase() ?? "";
    return contacts.some((contact) => contact === id || (name.length > 0 && contact.includes(name)));
  };
  const selected = npcs
    .filter((npc) => npc.knows !== undefined && npc.knows.length > 0)
    .map((npc) => ({
      npc,
      tier: present.has(npc.id) ? 0 : contactMatch(npc) ? 1 : 2,
    }))
    .sort((left, right) => {
      if (left.tier !== right.tier) return left.tier - right.tier;
      return npcNumericId(right.npc.id) - npcNumericId(left.npc.id);
    })
    .slice(0, PLAN_KNOWS_MAX_NPCS)
    .map((entry) => entry.npc);
  if (selected.length === 0) return [];
  const entries = selected.map((npc) => {
    const label =
      npc.name !== undefined && npc.name !== null && npc.name.trim().length > 0 ? npc.name : npc.id;
    return { prefix: `- ${label}: knows: `, items: [...(npc.knows ?? [])] };
  });
  const buildLines = (): string[] => {
    const lines: string[] = [PLAN_KNOWS_SECTION_HEADER];
    for (const entry of entries) {
      if (entry.items.length === 0) continue;
      lines.push(`${entry.prefix}${entry.items.join("; ")}`);
    }
    return lines;
  };
  const sectionLength = (lines: string[]): number =>
    lines.reduce((total, line) => total + codePointLength(line), lines.length - 1);
  while (sectionLength(buildLines()) > PLAN_KNOWS_MAX_CODE_POINTS) {
    let dropped = false;
    for (const entry of entries) {
      if (entry.items.length <= 1) continue;
      entry.items.shift();
      dropped = true;
      if (sectionLength(buildLines()) <= PLAN_KNOWS_MAX_CODE_POINTS) break;
    }
    if (dropped) continue;
    let last = -1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if ((entries[index]?.items.length ?? 0) > 0) {
        last = index;
        break;
      }
    }
    if (last < 0) break;
    const lowest = entries[last];
    if (lowest) lowest.items = [];
  }
  const lines = buildLines();
  return lines.length > 1 ? lines : [];
}

export interface ReplanPromptQuest {
  id: string;
  title: string;
  status: QuestStatus;
  threadId?: string;
  objective?: string;
  giverId?: string;
  involvedIds?: readonly string[];
}

export interface ReplanPromptFact {
  id?: string;
  text: string;
  kind: FactKind;
  status: "active" | "closed";
  aboutId?: string;
}

export const PLAN_ABSENT_SECTION_HEADER = "Absent people with open business:";
export const PLAN_ABSENT_MAX_NPCS = 8;
export const PLAN_ABSENT_REASON_MAX_CODE_POINTS = 120;
export const PLAN_ABSENT_LINE_MAX_CODE_POINTS = 300;

function renderThreadCastLine(thread: PlanThread): string | null {
  if (!thread.cast || thread.cast.length === 0) return null;
  const entries = thread.cast.map((entry) => {
    const tag = entry.npcId !== undefined ? ` [${entry.npcId}]` : "";
    return `${entry.name} — ${entry.reason}${tag}`;
  });
  return `cast: ${entries.join("; ")}`;
}

// Absent NPCs with open business, lowest NPC ID first, at most 8. A line
// includes the NPC id so the model can return it as a cast npcId. Each reason
// piece is cut to 120 code points and the whole line to 300.
function renderAbsentPeopleLines(
  npcs: readonly KnowsPromptNpc[] | undefined,
  presentIds: readonly string[],
  openQuests: readonly ReplanPromptQuest[],
  facts: readonly ReplanPromptFact[] | undefined,
): string[] {
  if (!npcs || npcs.length === 0) return [];
  const present = new Set(presentIds);
  const quests = openQuests.filter((quest) => quest.status === "offered" || quest.status === "active");
  const activeFacts = (facts ?? []).filter(
    (fact) =>
      fact.status === "active" &&
      (fact.kind === "promise" || fact.kind === "debt") &&
      fact.aboutId !== undefined,
  );
  const ordered = npcs
    .filter((npc) => !present.has(npc.id) && (npc.status === undefined || !isInactiveNpcStatus(npc.status)))
    .slice()
    .sort((left, right) => {
      const diff = npcNumericId(left.id) - npcNumericId(right.id);
      return diff !== 0 ? diff : left.id.localeCompare(right.id);
    });
  const lines: string[] = [];
  for (const npc of ordered) {
    const parts: string[] = [];
    const quest = quests.find(
      (entry) => entry.giverId === npc.id || (entry.involvedIds ?? []).some((id) => id === npc.id),
    );
    if (quest) {
      parts.push(`quest ${truncateCodePoints(quest.title.trim(), PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    const fact = activeFacts.find((entry) => entry.aboutId === npc.id);
    if (fact) {
      parts.push(`${fact.kind} ${truncateCodePoints(fact.text.trim(), PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    const want = npc.want?.trim() ?? "";
    if (want.length > 0) {
      parts.push(`wants ${truncateCodePoints(want, PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    const nextAction = npc.nextAction?.trim() ?? "";
    if (nextAction.length > 0) {
      parts.push(`next ${truncateCodePoints(nextAction, PLAN_ABSENT_REASON_MAX_CODE_POINTS)}`);
    }
    if (parts.length === 0) continue;
    const name = npc.name?.trim() ?? "";
    const label = name.length > 0 ? name : npc.id;
    lines.push(
      truncateCodePoints(`- ${npc.id}: ${label} — ${parts.join("; ")}`, PLAN_ABSENT_LINE_MAX_CODE_POINTS),
    );
    if (lines.length >= PLAN_ABSENT_MAX_NPCS) break;
  }
  return lines;
}

function renderAbsentPeopleSection(
  npcs: readonly KnowsPromptNpc[] | undefined,
  presentIds: readonly string[],
  openQuests: readonly ReplanPromptQuest[],
  facts: readonly ReplanPromptFact[] | undefined,
  omit: boolean,
): string[] {
  if (omit) return [];
  const lines = renderAbsentPeopleLines(npcs, presentIds, openQuests, facts);
  return lines.length > 0 ? [PLAN_ABSENT_SECTION_HEADER, ...lines] : [];
}

export interface ReplanPromptInput {
  campaign: Campaign;
  plan: WorldPlan;
  trigger: ReplanTrigger;
  protectedThreadIds?: readonly string[];
  scene: { location: string; present: readonly ReplanPromptPresent[] };
  npcs?: readonly KnowsPromptNpc[];
  facts?: readonly ReplanPromptFact[];
  openQuests: readonly ReplanPromptQuest[];
  recaps: readonly { storyPoint: number; recap: string }[];
  previousActions?: readonly { kind: TurnActActionKind; text: string }[];
  action: { kind: TurnActActionKind; text: string };
}

interface ReplanState {
  cut: SetupCutState;
  recaps: { storyPoint: number; recap: string }[];
  previousActions: { kind: TurnActActionKind; text: string }[];
  presentIdsOnly: boolean;
  omitKnows: boolean;
  omitAbsentPeople: boolean;
  omitLinkedQuests: boolean;
  sideSecretsRemoved: boolean;
  mainSecretRemoved: boolean;
  mainContactRemoved: boolean;
  mainTurnRemoved: boolean;
  mainConclusionRemoved: boolean;
  repair?: PromptBuildOptions["repair"];
}

function renderReplanThread(thread: PlanThread, index: number, state: ReplanState): string {
  const isMain = index === 0;
  const parts = [`- ${thread.id}: ${thread.title} | objective: ${thread.objective} | lead: ${thread.lead}`];
  if (!state.sideSecretsRemoved || isMain) {
    if (thread.contact !== undefined && (!isMain || !state.mainContactRemoved)) {
      parts.push(`contact: ${thread.contact}`);
    }
  }
  if (!state.sideSecretsRemoved || isMain) {
    if (thread.secret.length > 0 && (!isMain || !state.mainSecretRemoved)) {
      parts.push(`secret: ${thread.secret}`);
    }
  }
  if (!state.sideSecretsRemoved || isMain) {
    if (thread.turn.length > 0 && (!isMain || !state.mainTurnRemoved)) {
      parts.push(`turn: ${thread.turn}`);
    }
  }
  if (!state.sideSecretsRemoved || isMain) {
    if (thread.conclusion.length > 0 && (!isMain || !state.mainConclusionRemoved)) {
      parts.push(`conclusion: ${thread.conclusion}`);
    }
    const castLine = renderThreadCastLine(thread);
    if (castLine !== null) parts.push(castLine);
  }
  return parts.join(" | ");
}

function actionLine(kind: TurnActActionKind, text: string): string {
  return `${kind === "say" ? "Say" : "Do"}: ${text}`;
}

function renderReplanMessages(input: ReplanPromptInput, state: ReplanState): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: REPLAN_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
  ];
  const sections: string[] = [];
  const protectedIds = input.protectedThreadIds ?? [];
  const reasonParts = [
    `Eligibility reason: ${input.trigger === "no_thread" ? "no live threads" : "a cold thread"}.`,
  ];
  if (protectedIds.length > 0) {
    reasonParts.push(`Protected thread ids to retain: ${protectedIds.join(", ")}.`);
  }
  sections.push(reasonParts.join("\n"));
  sections.push(`Story hook:\n${input.plan.hook}`);
  sections.push(
    [
      "Live threads:",
      ...input.plan.threads.map((thread, index) => renderReplanThread(thread, index, state)),
    ].join("\n"),
  );
  const present = input.scene.present.map((entry) =>
    state.presentIdsOnly ? entry.id : entry.name ? `${entry.id}: ${entry.name}` : entry.id,
  );
  sections.push(`Scene: ${input.scene.location}\nPresent: ${present.join(", ") || "(none)"}`);
  const knowsLines = renderPlanKnowsSection(
    input.npcs,
    input.scene.present.map((entry) => entry.id),
    input.plan.threads,
    state.omitKnows,
  );
  if (knowsLines.length > 0) sections.push(knowsLines.join("\n"));
  const absentLines = renderAbsentPeopleSection(
    input.npcs,
    input.scene.present.map((entry) => entry.id),
    input.openQuests,
    input.facts,
    state.omitAbsentPeople,
  );
  if (absentLines.length > 0) sections.push(absentLines.join("\n"));
  const openQuests = input.openQuests
    .filter(
      (quest) => (quest.status === "offered" || quest.status === "active") && quest.threadId !== undefined,
    )
    .slice(0, 3);
  if (!state.omitLinkedQuests && openQuests.length > 0) {
    sections.push(
      [
        "Linked open quests:",
        ...openQuests.map(
          (quest) =>
            `- ${quest.id}: ${quest.title} (${quest.status}${quest.threadId ? `, ${quest.threadId}` : ""})${quest.objective ? ` | ${quest.objective}` : ""}`,
        ),
      ].join("\n"),
    );
  }
  if (state.recaps.length > 0) {
    sections.push(
      ["Recent recaps:", ...state.recaps.map((entry) => `- ${entry.storyPoint}: ${entry.recap}`)].join("\n"),
    );
  }
  if (state.previousActions.length > 0) {
    sections.push(
      [
        "Earlier actions:",
        ...state.previousActions.map((entry) => `- ${actionLine(entry.kind, entry.text)}`),
      ].join("\n"),
    );
  }
  sections.push(
    `CURRENT PLAYER ACTION (${input.action.kind === "say" ? "Say" : "Do"}): ${input.action.text}`,
  );
  messages.push({ role: "user", content: sections.join("\n\n") });
  return appendRepair(messages, "replan", state.repair);
}

function initialReplanState(input: ReplanPromptInput, repair?: PromptBuildOptions["repair"]): ReplanState {
  return {
    cut: initialSetupCut(),
    recaps: input.recaps.slice(-4).map((entry) => ({ ...entry })),
    previousActions: (input.previousActions ?? []).slice(-2).map((entry) => ({ ...entry })),
    presentIdsOnly: false,
    omitKnows: false,
    omitAbsentPeople: false,
    omitLinkedQuests: false,
    sideSecretsRemoved: false,
    mainSecretRemoved: false,
    mainContactRemoved: false,
    mainTurnRemoved: false,
    mainConclusionRemoved: false,
    ...(repair ? { repair } : {}),
  };
}

export function buildReplanMessages(input: ReplanPromptInput): PromptMessage[] {
  return renderReplanMessages(input, initialReplanState(input));
}

export function fitReplanMessages(
  input: ReplanPromptInput,
  options: PromptBuildOptions = {},
): PromptFitResult {
  const state = initialReplanState(input, options.repair);
  const hasKnows = (input.npcs ?? []).some((npc) => npc.knows !== undefined && npc.knows.length > 0);
  const hasAbsentPeople =
    renderAbsentPeopleLines(
      input.npcs,
      input.scene.present.map((entry) => entry.id),
      input.openQuests,
      input.facts,
    ).length > 0;
  const steps: PromptFitStep<ReplanState>[] = [
    {
      code: "replan:drop_oldest_recap",
      apply: (current) => {
        if (current.recaps.length === 0) return false;
        current.recaps.shift();
        return true;
      },
    },
    {
      code: "replan:omit_knows",
      apply: (current) => {
        if (!hasKnows || current.omitKnows) return false;
        current.omitKnows = true;
        return true;
      },
    },
    {
      code: "replan:omit_absent_people",
      apply: (current) => {
        if (!hasAbsentPeople || current.omitAbsentPeople) return false;
        current.omitAbsentPeople = true;
        return true;
      },
    },
    {
      code: "replan:drop_older_action",
      apply: (current) => {
        if (current.previousActions.length === 0) return false;
        current.previousActions.shift();
        return true;
      },
    },
    {
      code: "replan:omit_linked_quests",
      apply: (current) => {
        if (current.omitLinkedQuests) return false;
        current.omitLinkedQuests = true;
        return true;
      },
    },
    ...setupCutSteps<ReplanState>("replan", true, false, true),
    {
      code: "replan:present_ids_only",
      apply: (current) => {
        if (current.presentIdsOnly) return false;
        current.presentIdsOnly = true;
        return true;
      },
    },
    {
      code: "replan:omit_side_secret_contact",
      apply: (current) => {
        if (current.sideSecretsRemoved) return false;
        current.sideSecretsRemoved = true;
        return true;
      },
    },
    {
      code: "replan:omit_main_secret",
      apply: (current) => {
        if (current.mainSecretRemoved) return false;
        current.mainSecretRemoved = true;
        return true;
      },
    },
    {
      code: "replan:omit_main_contact",
      apply: (current) => {
        if (current.mainContactRemoved) return false;
        current.mainContactRemoved = true;
        return true;
      },
    },
    {
      code: "replan:omit_main_turn",
      apply: (current) => {
        if (current.mainTurnRemoved) return false;
        current.mainTurnRemoved = true;
        return true;
      },
    },
    {
      code: "replan:omit_main_conclusion",
      apply: (current) => {
        if (current.mainConclusionRemoved) return false;
        current.mainConclusionRemoved = true;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderReplanMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}

export interface ChapterReplanPromptNpc {
  id: string;
  name?: string | null;
  knownToPlayer?: boolean;
}

export interface ChapterReplanPromptInput {
  campaign: Campaign;
  plan: WorldPlan;
  closing: { prose: string; recap: string };
  chapterNpcs: readonly ChapterReplanPromptNpc[];
  scene: { location: string; present: readonly ReplanPromptPresent[] };
  npcs?: readonly KnowsPromptNpc[];
  facts?: readonly ReplanPromptFact[];
  openQuests: readonly ReplanPromptQuest[];
  recaps: readonly { storyPoint: number; recap: string }[];
  previousActions?: readonly { kind: TurnActActionKind; text: string }[];
  action: { kind: TurnActActionKind; text: string };
  // Chapter cards' choice values in the current story, oldest chapter first.
  storyChoices?: readonly { chapter: number; choice: string }[];
}

export const CHAPTER_REPLAN_PHASE_LINE = (storyChapter: number, storyChapters: number): string =>
  storyChapter >= storyChapters
    ? `Final chapter of this story (${storyChapter} of ${storyChapters}): the new main thread's conclusion answers the hook, and its secret is the hook's answer.`
    : `Chapter ${storyChapter} of ${storyChapters} in this story: the new main thread answers part of the hook.`;

interface ChapterReplanState {
  cut: SetupCutState;
  recaps: { storyPoint: number; recap: string }[];
  previousActions: { kind: TurnActActionKind; text: string }[];
  closingProseLimit: number | null;
  presentIdsOnly: boolean;
  omitKnows: boolean;
  omitAbsentPeople: boolean;
  omitLinkedQuests: boolean;
  npcIdsOnly: boolean;
  omitThreadDetail: boolean;
  repair?: PromptBuildOptions["repair"];
}

function renderPlanThreadLine(thread: PlanThread, omitDetail: boolean): string {
  const parts = [`- ${thread.id}: ${thread.title} | objective: ${thread.objective} | lead: ${thread.lead}`];
  if (!omitDetail) {
    if (thread.contact !== undefined) parts.push(`contact: ${thread.contact}`);
    if (thread.secret.length > 0) parts.push(`secret: ${thread.secret}`);
    if (thread.turn.length > 0) parts.push(`turn: ${thread.turn}`);
    if (thread.conclusion.length > 0) parts.push(`conclusion: ${thread.conclusion}`);
    const castLine = renderThreadCastLine(thread);
    if (castLine !== null) parts.push(castLine);
  }
  parts.push(`inPlay: ${thread.inPlay ? "yes" : "no"}`);
  return parts.join(" | ");
}

function renderChapterReplanThread(thread: PlanThread, state: ChapterReplanState): string {
  return renderPlanThreadLine(thread, state.omitThreadDetail);
}

function renderChapterReplanMessages(
  input: ChapterReplanPromptInput,
  state: ChapterReplanState,
): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: CHAPTER_REPLAN_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
  ];
  const sections: string[] = [];
  sections.push("Chapter Replan: the previous main thread closed. Begin the next chapter.");
  sections.push(CHAPTER_REPLAN_PHASE_LINE(storyChapterOf(input.plan), input.plan.storyChapters));
  const storyChoices = (input.storyChoices ?? []).filter((entry) => entry.choice.trim().length > 0);
  if (storyChoices.length > 0) {
    sections.push(
      `Choices so far in this story: ${storyChoices.map((entry) => `chapter ${entry.chapter}: ${entry.choice}`).join("; ")}`,
    );
  }
  sections.push(`Story hook:\n${input.plan.hook}`);
  sections.push(
    [
      "Live side threads:",
      ...input.plan.threads.map((thread) => renderChapterReplanThread(thread, state)),
    ].join("\n"),
  );
  const recap = input.closing.recap.trim();
  const prose =
    state.closingProseLimit === null
      ? input.closing.prose
      : truncateCodePoints(input.closing.prose, state.closingProseLimit);
  sections.push(
    ["Closing turn:", ...(recap.length > 0 ? [`Recap: ${recap}`] : []), `Prose:\n${prose}`].join("\n"),
  );
  if (input.chapterNpcs.length > 0) {
    sections.push(
      [
        "NPCs present in the chapter:",
        ...input.chapterNpcs.map((npc) =>
          state.npcIdsOnly || !npc.name ? `- ${npc.id}` : `- ${npc.id}: ${npc.name}`,
        ),
      ].join("\n"),
    );
  }
  const present = input.scene.present.map((entry) =>
    state.presentIdsOnly ? entry.id : entry.name ? `${entry.id}: ${entry.name}` : entry.id,
  );
  sections.push(`Scene: ${input.scene.location}\nPresent: ${present.join(", ") || "(none)"}`);
  const knowsLines = renderPlanKnowsSection(
    input.npcs,
    input.scene.present.map((entry) => entry.id),
    input.plan.threads,
    state.omitKnows,
  );
  if (knowsLines.length > 0) sections.push(knowsLines.join("\n"));
  const absentLines = renderAbsentPeopleSection(
    input.npcs,
    input.scene.present.map((entry) => entry.id),
    input.openQuests,
    input.facts,
    state.omitAbsentPeople,
  );
  if (absentLines.length > 0) sections.push(absentLines.join("\n"));
  const openQuests = input.openQuests
    .filter(
      (quest) => (quest.status === "offered" || quest.status === "active") && quest.threadId !== undefined,
    )
    .slice(0, 3);
  if (!state.omitLinkedQuests && openQuests.length > 0) {
    sections.push(
      [
        "Linked open quests:",
        ...openQuests.map(
          (quest) =>
            `- ${quest.id}: ${quest.title} (${quest.status}${quest.threadId ? `, ${quest.threadId}` : ""})${quest.objective ? ` | ${quest.objective}` : ""}`,
        ),
      ].join("\n"),
    );
  }
  if (state.recaps.length > 0) {
    sections.push(
      ["Recent recaps:", ...state.recaps.map((entry) => `- ${entry.storyPoint}: ${entry.recap}`)].join("\n"),
    );
  }
  if (state.previousActions.length > 0) {
    sections.push(
      [
        "Earlier actions:",
        ...state.previousActions.map((entry) => `- ${actionLine(entry.kind, entry.text)}`),
      ].join("\n"),
    );
  }
  sections.push(
    `CURRENT PLAYER ACTION (${input.action.kind === "say" ? "Say" : "Do"}): ${input.action.text}`,
  );
  messages.push({ role: "user", content: sections.join("\n\n") });
  return appendRepair(messages, "replan", state.repair);
}

function initialChapterReplanState(
  input: ChapterReplanPromptInput,
  repair?: PromptBuildOptions["repair"],
): ChapterReplanState {
  return {
    cut: initialSetupCut(),
    recaps: input.recaps.slice(-4).map((entry) => ({ ...entry })),
    previousActions: (input.previousActions ?? []).slice(-2).map((entry) => ({ ...entry })),
    closingProseLimit: null,
    presentIdsOnly: false,
    omitKnows: false,
    omitAbsentPeople: false,
    omitLinkedQuests: false,
    npcIdsOnly: false,
    omitThreadDetail: false,
    ...(repair ? { repair } : {}),
  };
}

export function buildChapterReplanMessages(input: ChapterReplanPromptInput): PromptMessage[] {
  return renderChapterReplanMessages(input, initialChapterReplanState(input));
}

export function fitChapterReplanMessages(
  input: ChapterReplanPromptInput,
  options: PromptBuildOptions = {},
): PromptFitResult {
  const state = initialChapterReplanState(input, options.repair);
  const hasKnows = (input.npcs ?? []).some((npc) => npc.knows !== undefined && npc.knows.length > 0);
  const hasAbsentPeople =
    renderAbsentPeopleLines(
      input.npcs,
      input.scene.present.map((entry) => entry.id),
      input.openQuests,
      input.facts,
    ).length > 0;
  const steps: PromptFitStep<ChapterReplanState>[] = [
    {
      code: "chapter_replan:drop_oldest_recap",
      apply: (current) => {
        if (current.recaps.length === 0) return false;
        current.recaps.shift();
        return true;
      },
    },
    {
      code: "chapter_replan:omit_knows",
      apply: (current) => {
        if (!hasKnows || current.omitKnows) return false;
        current.omitKnows = true;
        return true;
      },
    },
    {
      code: "chapter_replan:omit_absent_people",
      apply: (current) => {
        if (!hasAbsentPeople || current.omitAbsentPeople) return false;
        current.omitAbsentPeople = true;
        return true;
      },
    },
    {
      code: "chapter_replan:drop_older_action",
      apply: (current) => {
        if (current.previousActions.length === 0) return false;
        current.previousActions.shift();
        return true;
      },
    },
    {
      code: "chapter_replan:cut_closing_prose_2000",
      apply: (current) => {
        if (current.closingProseLimit !== null) return false;
        current.closingProseLimit = 2000;
        return true;
      },
    },
    {
      code: "chapter_replan:cut_closing_prose_800",
      apply: (current) => {
        if (current.closingProseLimit !== 2000) return false;
        current.closingProseLimit = 800;
        return true;
      },
    },
    {
      code: "chapter_replan:omit_linked_quests",
      apply: (current) => {
        if (current.omitLinkedQuests) return false;
        current.omitLinkedQuests = true;
        return true;
      },
    },
    ...setupCutSteps<ChapterReplanState>("chapter_replan", true, false, true),
    {
      code: "chapter_replan:present_ids_only",
      apply: (current) => {
        if (current.presentIdsOnly) return false;
        current.presentIdsOnly = true;
        return true;
      },
    },
    {
      code: "chapter_replan:npc_ids_only",
      apply: (current) => {
        if (current.npcIdsOnly) return false;
        current.npcIdsOnly = true;
        return true;
      },
    },
    {
      code: "chapter_replan:omit_thread_detail",
      apply: (current) => {
        if (current.omitThreadDetail) return false;
        current.omitThreadDetail = true;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderChapterReplanMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}

export interface StoryPlanPromptInput {
  campaign: Campaign;
  plan: WorldPlan;
  scene: { location: string; present: readonly ReplanPromptPresent[] };
  time: WorldTime;
  npcs?: readonly KnowsPromptNpc[];
  facts?: readonly ReplanPromptFact[];
  openQuests: readonly ReplanPromptQuest[];
  recaps: readonly { storyPoint: number; recap: string }[];
  // Chapter cards' choice values in the ended story, oldest chapter first.
  storyChoices?: readonly { chapter: number; choice: string }[];
  action: { kind: TurnActActionKind; text: string };
}

export const STORY_PLAN_PEOPLE_HEADER = "Known people:";
export const STORY_PLAN_PEOPLE_MAX = 12;
export const STORY_PLAN_FACTS_HEADER = "Active lasting facts (newest 20):";
export const STORY_PLAN_FACTS_MAX = 20;
export const STORY_PLAN_OPEN_QUESTS_HEADER = "Open quests:";
export const STORY_PLAN_OLD_THREADS_HEADER = "Old side threads:";

// Known people: present first, then open-quest givers and involved people,
// then the highest NPC id. Inactive NPCs are skipped. Each line carries the
// NPC id, role, and want; an unmet NPC is marked (not met).
function renderStoryPeopleLines(
  npcs: readonly KnowsPromptNpc[] | undefined,
  presentIds: readonly string[],
  openQuests: readonly ReplanPromptQuest[],
  limit: number,
): string[] {
  if (!npcs || npcs.length === 0 || limit <= 0) return [];
  const presentOrder = new Map(presentIds.map((id, index) => [id, index]));
  const questPeople = new Set<string>();
  for (const quest of openQuests) {
    if (quest.status !== "offered" && quest.status !== "active") continue;
    if (quest.giverId !== undefined) questPeople.add(quest.giverId);
    for (const id of quest.involvedIds ?? []) questPeople.add(id);
  }
  const ordered = npcs
    .filter((npc) => npc.status === undefined || !isInactiveNpcStatus(npc.status))
    .map((npc) => ({
      npc,
      tier: presentOrder.has(npc.id) ? 0 : questPeople.has(npc.id) ? 1 : 2,
      presentIndex: presentOrder.get(npc.id) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => {
      if (left.tier !== right.tier) return left.tier - right.tier;
      if (left.tier === 0 && left.presentIndex !== right.presentIndex) {
        return left.presentIndex - right.presentIndex;
      }
      const diff = npcNumericId(right.npc.id) - npcNumericId(left.npc.id);
      return diff !== 0 ? diff : left.npc.id.localeCompare(right.npc.id);
    })
    .slice(0, limit);
  const lines = ordered.map(({ npc }) => {
    const name = npc.name?.trim() ?? "";
    const label = `${name.length > 0 ? name : npc.id}${npc.knownToPlayer === false ? " (not met)" : ""}`;
    const parts: string[] = [];
    const role = npc.role?.trim() ?? "";
    if (role.length > 0) parts.push(`role: ${role}`);
    const want = npc.want?.trim() ?? "";
    if (want.length > 0) parts.push(`wants ${want}`);
    return `- ${npc.id}: ${label}${parts.length > 0 ? ` — ${parts.join("; ")}` : ""}`;
  });
  return [STORY_PLAN_PEOPLE_HEADER, ...lines];
}

// Active lasting non-scene, non-possession facts, newest 20. A clue with no
// valid NPC or quest link is scene-scoped and omitted.
function renderStoryFactsLines(
  facts: readonly ReplanPromptFact[] | undefined,
  npcs: readonly KnowsPromptNpc[] | undefined,
  openQuests: readonly ReplanPromptQuest[],
  limit: number,
): string[] {
  if (!facts || facts.length === 0 || limit <= 0) return [];
  const npcIds = new Set((npcs ?? []).map((npc) => npc.id));
  const questIds = new Set(openQuests.map((quest) => quest.id));
  const lasting = facts.filter((fact) => {
    if (fact.status !== "active") return false;
    if (fact.kind === "scene" || fact.kind === "possession") return false;
    if (fact.kind !== "clue") return true;
    return fact.aboutId !== undefined && (npcIds.has(fact.aboutId) || questIds.has(fact.aboutId));
  });
  const numeric = (id: string | undefined): number => {
    if (id === undefined) return 0;
    const value = Number(id.slice(id.lastIndexOf(":") + 1));
    return Number.isFinite(value) ? value : 0;
  };
  const selected = lasting
    .slice()
    .sort((left, right) => {
      const diff = numeric(right.id) - numeric(left.id);
      return diff !== 0 ? diff : (right.id ?? "").localeCompare(left.id ?? "");
    })
    .slice(0, limit);
  const lines = selected.map(
    (fact) => `- ${fact.kind}: ${fact.text}${fact.aboutId !== undefined ? ` (about ${fact.aboutId})` : ""}`,
  );
  return [STORY_PLAN_FACTS_HEADER, ...lines];
}

function renderStoryOpenQuestLines(openQuests: readonly ReplanPromptQuest[], omit: boolean): string[] {
  if (omit) return [];
  const open = openQuests.filter((quest) => quest.status === "offered" || quest.status === "active");
  if (open.length === 0) return [];
  return [
    STORY_PLAN_OPEN_QUESTS_HEADER,
    ...open.map(
      (quest) =>
        `- ${quest.id}: ${quest.title} (${quest.status})${quest.objective ? ` | ${quest.objective}` : ""}`,
    ),
  ];
}

function renderStoryOldThreadLines(plan: WorldPlan, omitDetail: boolean): string[] {
  const threads = plan.threads.filter((thread) => thread.inPlay);
  if (threads.length === 0) return [];
  return [
    STORY_PLAN_OLD_THREADS_HEADER,
    ...threads.map((thread) => renderPlanThreadLine(thread, omitDetail)),
  ];
}

interface StoryPlanState {
  cut: SetupCutState;
  recaps: { storyPoint: number; recap: string }[];
  peopleLimit: number;
  factsLimit: number;
  omitKnows: boolean;
  omitOpenQuests: boolean;
  omitThreadDetail: boolean;
  presentIdsOnly: boolean;
  repair?: PromptBuildOptions["repair"];
}

function renderStoryPlanMessages(input: StoryPlanPromptInput, state: StoryPlanState): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: STORY_PLAN_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
  ];
  const sections: string[] = [];
  sections.push(traitsPromptLine(input.campaign.traits));
  sections.push(`Previous story hook:\n${input.plan.hook}`);
  const storyChoices = (input.storyChoices ?? []).filter((entry) => entry.choice.trim().length > 0);
  if (storyChoices.length > 0) {
    sections.push(
      `Choices in that story: ${storyChoices.map((entry) => `chapter ${entry.chapter}: ${entry.choice}`).join("; ")}`,
    );
  }
  const presentIds = input.scene.present.map((entry) => entry.id);
  const peopleLines = renderStoryPeopleLines(input.npcs, presentIds, input.openQuests, state.peopleLimit);
  if (peopleLines.length > 0) sections.push(peopleLines.join("\n"));
  const knowsLines = renderPlanKnowsSection(input.npcs, presentIds, input.plan.threads, state.omitKnows);
  if (knowsLines.length > 0) sections.push(knowsLines.join("\n"));
  const questLines = renderStoryOpenQuestLines(input.openQuests, state.omitOpenQuests);
  if (questLines.length > 0) sections.push(questLines.join("\n"));
  const factLines = renderStoryFactsLines(input.facts, input.npcs, input.openQuests, state.factsLimit);
  if (factLines.length > 0) sections.push(factLines.join("\n"));
  sections.push(carryingLine({ facts: input.facts ?? [] }));
  const oldThreadLines = renderStoryOldThreadLines(input.plan, state.omitThreadDetail);
  if (oldThreadLines.length > 0) sections.push(oldThreadLines.join("\n"));
  if (state.recaps.length > 0) {
    sections.push(
      ["Recent recaps:", ...state.recaps.map((entry) => `- ${entry.storyPoint}: ${entry.recap}`)].join("\n"),
    );
  }
  const present = input.scene.present.map((entry) =>
    state.presentIdsOnly ? entry.id : entry.name ? `${entry.id}: ${entry.name}` : entry.id,
  );
  sections.push(
    [
      `Time: ${formatWorldTime(input.time)}`,
      `Scene: ${input.scene.location}`,
      `Present: ${present.join(", ") || "(none)"}`,
    ].join("\n"),
  );
  sections.push(
    `CURRENT PLAYER ACTION (${input.action.kind === "say" ? "Say" : "Do"}): ${input.action.text}`,
  );
  messages.push({ role: "user", content: sections.join("\n\n") });
  return appendRepair(messages, "plan", state.repair);
}

function initialStoryPlanState(
  input: StoryPlanPromptInput,
  repair?: PromptBuildOptions["repair"],
): StoryPlanState {
  return {
    cut: initialSetupCut(),
    recaps: input.recaps.slice(-4).map((entry) => ({ ...entry })),
    peopleLimit: STORY_PLAN_PEOPLE_MAX,
    factsLimit: STORY_PLAN_FACTS_MAX,
    omitKnows: false,
    omitOpenQuests: false,
    omitThreadDetail: false,
    presentIdsOnly: false,
    ...(repair ? { repair } : {}),
  };
}

export function buildStoryPlanMessages(input: StoryPlanPromptInput): PromptMessage[] {
  return renderStoryPlanMessages(input, initialStoryPlanState(input));
}

export function fitStoryPlanMessages(
  input: StoryPlanPromptInput,
  options: PromptBuildOptions = {},
): PromptFitResult {
  const state = initialStoryPlanState(input, options.repair);
  const presentIds = input.scene.present.map((entry) => entry.id);
  const hasKnows = (input.npcs ?? []).some((npc) => npc.knows !== undefined && npc.knows.length > 0);
  const hasPeople = renderStoryPeopleLines(input.npcs, presentIds, input.openQuests, 1).length > 0;
  const hasFacts = renderStoryFactsLines(input.facts, input.npcs, input.openQuests, 1).length > 0;
  const hasOpenQuests = input.openQuests.some(
    (quest) => quest.status === "offered" || quest.status === "active",
  );
  const hasOldThreads = input.plan.threads.some((thread) => thread.inPlay);
  const steps: PromptFitStep<StoryPlanState>[] = [
    {
      code: "story_plan:drop_oldest_recap",
      apply: (current) => {
        if (current.recaps.length === 0) return false;
        current.recaps.shift();
        return true;
      },
    },
    {
      code: "story_plan:omit_knows",
      apply: (current) => {
        if (!hasKnows || current.omitKnows) return false;
        current.omitKnows = true;
        return true;
      },
    },
    {
      code: "story_plan:cut_people_6",
      apply: (current) => {
        if (!hasPeople || current.peopleLimit <= 6) return false;
        current.peopleLimit = 6;
        return true;
      },
    },
    {
      code: "story_plan:cut_people_3",
      apply: (current) => {
        if (!hasPeople || current.peopleLimit <= 3) return false;
        current.peopleLimit = 3;
        return true;
      },
    },
    {
      code: "story_plan:omit_people",
      apply: (current) => {
        if (!hasPeople || current.peopleLimit === 0) return false;
        current.peopleLimit = 0;
        return true;
      },
    },
    {
      code: "story_plan:cut_facts_10",
      apply: (current) => {
        if (!hasFacts || current.factsLimit <= 10) return false;
        current.factsLimit = 10;
        return true;
      },
    },
    {
      code: "story_plan:cut_facts_5",
      apply: (current) => {
        if (!hasFacts || current.factsLimit <= 5) return false;
        current.factsLimit = 5;
        return true;
      },
    },
    {
      code: "story_plan:omit_facts",
      apply: (current) => {
        if (!hasFacts || current.factsLimit === 0) return false;
        current.factsLimit = 0;
        return true;
      },
    },
    {
      code: "story_plan:omit_open_quests",
      apply: (current) => {
        if (!hasOpenQuests || current.omitOpenQuests) return false;
        current.omitOpenQuests = true;
        return true;
      },
    },
    ...setupCutSteps<StoryPlanState>("story_plan", true, false, true),
    {
      code: "story_plan:present_ids_only",
      apply: (current) => {
        if (current.presentIdsOnly) return false;
        current.presentIdsOnly = true;
        return true;
      },
    },
    {
      code: "story_plan:omit_thread_detail",
      apply: (current) => {
        if (!hasOldThreads || current.omitThreadDetail) return false;
        current.omitThreadDetail = true;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderStoryPlanMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}

export interface PitchPromptInput {
  campaign: Campaign;
  chosenCharacter?: GuidedCharacter | null;
  drivesLine?: string | null;
  previousPitch?: string | null;
  feedback?: string | null;
}

interface PitchState {
  cut: SetupCutState;
  previousPitch: string | null;
  feedback: string | null;
  repair?: PromptBuildOptions["repair"];
}

function renderPitchMessages(input: PitchPromptInput, state: PitchState): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: PITCH_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
  ];
  if (input.chosenCharacter) {
    const chosen = input.chosenCharacter;
    messages.push({
      role: "user",
      content: [
        "Chosen player character:",
        `Name: ${chosen.name}`,
        `Description: ${chosen.description}`,
        `Hook: ${chosen.hook}`,
        `Drive: ${chosen.drive}`,
      ].join("\n"),
    });
  }
  if (input.drivesLine && input.drivesLine.trim().length > 0) {
    messages.push({ role: "user", content: `Chosen Drives:\n${input.drivesLine}` });
  }
  if (state.previousPitch !== null && state.previousPitch.trim().length > 0) {
    messages.push({ role: "user", content: `Previous pitch:\n${state.previousPitch}` });
  }
  if (state.feedback !== null && state.feedback.trim().length > 0) {
    messages.push({ role: "user", content: `Player feedback:\n${state.feedback}` });
  }
  messages.push({
    role: "user",
    content: "Write a new player-safe Story pitch for this campaign setup.",
  });
  return appendRepair(messages, "pitch", state.repair);
}

function initialPitchState(input: PitchPromptInput, repair?: PromptBuildOptions["repair"]): PitchState {
  return {
    cut: initialSetupCut(),
    previousPitch: input.previousPitch ?? null,
    feedback: input.feedback ?? null,
    ...(repair ? { repair } : {}),
  };
}

export function buildPitchMessages(input: PitchPromptInput): PromptMessage[] {
  return renderPitchMessages(input, initialPitchState(input));
}

export function fitPitchMessages(input: PitchPromptInput, options: PromptBuildOptions = {}): PromptFitResult {
  const state = initialPitchState(input, options.repair);
  const steps: PromptFitStep<PitchState>[] = [
    ...setupCutSteps<PitchState>("pitch", false, false, true),
    {
      code: "pitch:cut_previous_pitch_300",
      apply: (current) => {
        if (current.previousPitch === null) return false;
        if (codePointLength(current.previousPitch) <= PITCH_LIMITS.previousPitchCut) return false;
        const cut = truncateCodePoints(current.previousPitch, PITCH_LIMITS.previousPitchCut);
        if (cut === current.previousPitch) return false;
        current.previousPitch = cut;
        return true;
      },
    },
    {
      code: "pitch:omit_previous_pitch",
      apply: (current) => {
        if (current.previousPitch === null) return false;
        current.previousPitch = null;
        return true;
      },
    },
    {
      code: "pitch:cut_feedback_500",
      apply: (current) => {
        if (current.feedback === null) return false;
        if (codePointLength(current.feedback) <= PITCH_LIMITS.feedbackCut) return false;
        const cut = truncateCodePoints(current.feedback, PITCH_LIMITS.feedbackCut);
        if (cut === current.feedback) return false;
        current.feedback = cut;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderPitchMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}

export interface GuidedProposePromptInput {
  campaign: Campaign;
  request?: string | null;
}

interface GuidedProposeState {
  cut: SetupCutState;
  request: string | null;
  repair?: PromptBuildOptions["repair"];
}

function renderGuidedProposeMessages(
  input: GuidedProposePromptInput,
  state: GuidedProposeState,
): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: GUIDED_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, setupViewFromCut(state.cut)) },
  ];
  if (state.request !== null && state.request.trim().length > 0) {
    messages.push({ role: "user", content: `Player request:\n${state.request}` });
  }
  messages.push({
    role: "user",
    content: "Propose setup field suggestions, 3 to 4 characters, and 2 to 3 questions.",
  });
  return appendRepair(messages, "guided", state.repair);
}

function initialGuidedProposeState(
  input: GuidedProposePromptInput,
  repair?: PromptBuildOptions["repair"],
): GuidedProposeState {
  return {
    cut: initialSetupCut(),
    request: input.request ?? null,
    ...(repair ? { repair } : {}),
  };
}

export function buildGuidedProposeMessages(input: GuidedProposePromptInput): PromptMessage[] {
  return renderGuidedProposeMessages(input, initialGuidedProposeState(input));
}

export function fitGuidedProposeMessages(
  input: GuidedProposePromptInput,
  options: PromptBuildOptions = {},
): PromptFitResult {
  const state = initialGuidedProposeState(input, options.repair);
  const steps: PromptFitStep<GuidedProposeState>[] = [
    ...setupCutSteps<GuidedProposeState>("guided", false, false, true),
    {
      code: "guided:cut_request_500",
      apply: (current) => {
        if (current.request === null) return false;
        if (codePointLength(current.request) <= GUIDED_LIMITS.requestCut) return false;
        const cut = truncateCodePoints(current.request, GUIDED_LIMITS.requestCut);
        if (cut === current.request) return false;
        current.request = cut;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderGuidedProposeMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}

export interface GuidedRefinePromptInput {
  campaign: Campaign;
  previous: GuidedProposal;
  selection: GuidedSelection;
  answers: readonly string[];
  feedback?: string | null;
}

interface GuidedRefineState {
  cut: SetupCutState;
  unselectedNamesOnly: boolean;
  omitUnselectedCharacters: boolean;
  omitPreviousWritingQuestions: boolean;
  compactPremiseTone: boolean;
  selectedDescriptionLimit: number | null;
  currentFieldsCompacted: boolean;
  feedback: string | null;
  repair?: PromptBuildOptions["repair"];
}

function renderPreviousFields(fields: GuidedProposal["fields"], state: GuidedRefineState): string[] {
  if (!fields) return [];
  const lines: string[] = [];
  if (fields.title !== undefined) lines.push(`Title: ${fields.title}`);
  if (fields.premise !== undefined) {
    lines.push(
      `Premise: ${state.compactPremiseTone ? truncateCodePoints(fields.premise, 300) : fields.premise}`,
    );
  }
  if (fields.tone !== undefined) {
    lines.push(`Tone: ${state.compactPremiseTone ? truncateCodePoints(fields.tone, 300) : fields.tone}`);
  }
  if (!state.omitPreviousWritingQuestions && fields.writingDirections !== undefined) {
    lines.push(`Writing directions: ${fields.writingDirections}`);
  }
  if (fields.playerName !== undefined) lines.push(`Player: ${fields.playerName}`);
  if (fields.playerDescription !== undefined) {
    lines.push(`Player description: ${fields.playerDescription}`);
  }
  return lines;
}

function renderPreviousCharacter(
  character: GuidedCharacter,
  selected: boolean,
  state: GuidedRefineState,
): string | null {
  if (!selected) {
    if (state.omitUnselectedCharacters) return null;
    if (state.unselectedNamesOnly) return `- ${truncateCodePoints(character.name, 80)} (not selected)`;
    return `- ${character.name} (not selected)`;
  }
  const description =
    state.selectedDescriptionLimit !== null
      ? truncateCodePoints(character.description, state.selectedDescriptionLimit)
      : character.description;
  return [
    `- ${character.name} (selected)`,
    `  Description: ${description}`,
    `  Hook: ${character.hook}`,
    `  Drive: ${character.drive}`,
  ].join("\n");
}

function guidedRefineCurrentView(state: GuidedRefineState): SetupView {
  const view = setupViewFromCut(state.cut);
  if (state.compactPremiseTone && !state.currentFieldsCompacted) {
    view.premiseLimit = 1000;
    view.toneLimit = 300;
  }
  return view;
}

function renderGuidedRefineMessages(
  input: GuidedRefinePromptInput,
  state: GuidedRefineState,
): PromptMessage[] {
  const messages: PromptMessage[] = [
    { role: "system", content: GUIDED_SYSTEM_TEXT },
    { role: "user", content: campaignSection(input.campaign, guidedRefineCurrentView(state)) },
  ];
  const selected =
    "characterIndex" in input.selection
      ? (input.previous.characters[input.selection.characterIndex] ?? null)
      : null;
  const sections: string[] = [];
  sections.push(
    `Selection: ${
      "keepMine" in input.selection
        ? "keep my character"
        : `character ${input.selection.characterIndex + 1}${selected ? ` (${selected.name})` : ""}`
    }`,
  );
  sections.push(
    [
      "All answers:",
      ...input.answers.map((answer, index) => `- Q${index + 1}: ${answer || "(no answer)"}`),
    ].join("\n"),
  );
  const prevFields = renderPreviousFields(input.previous.fields, state);
  if (prevFields.length > 0 || input.previous.yourHook !== undefined) {
    sections.push(
      [
        "Previous fields:",
        ...prevFields,
        ...(input.previous.yourHook !== undefined ? [`Hook for keep mine: ${input.previous.yourHook}`] : []),
      ].join("\n"),
    );
  }
  const prevChars: string[] = [];
  input.previous.characters.forEach((character, index) => {
    const isSelected = "characterIndex" in input.selection && input.selection.characterIndex === index;
    const rendered = renderPreviousCharacter(character, isSelected, state);
    if (rendered !== null) prevChars.push(rendered);
  });
  if (prevChars.length > 0) {
    sections.push(["Previous characters:", ...prevChars].join("\n"));
  }
  if (!state.omitPreviousWritingQuestions && input.previous.questions.length > 0) {
    sections.push(
      [
        "Previous questions:",
        ...input.previous.questions.map((question) => `- ${question.text}: ${question.options.join(" | ")}`),
      ].join("\n"),
    );
  }
  if (state.feedback !== null && state.feedback.trim().length > 0) {
    sections.push(`Player feedback:\n${state.feedback}`);
  }
  sections.push("Revise the setup proposal using the selection, all answers, and feedback.");
  messages.push({ role: "user", content: sections.join("\n\n") });
  return appendRepair(messages, "guided", state.repair);
}

function initialGuidedRefineState(
  input: GuidedRefinePromptInput,
  repair?: PromptBuildOptions["repair"],
): GuidedRefineState {
  return {
    cut: initialSetupCut(),
    unselectedNamesOnly: false,
    omitUnselectedCharacters: false,
    omitPreviousWritingQuestions: false,
    compactPremiseTone: false,
    selectedDescriptionLimit: null,
    currentFieldsCompacted: false,
    feedback: input.feedback ?? null,
    ...(repair ? { repair } : {}),
  };
}

export function buildGuidedRefineMessages(input: GuidedRefinePromptInput): PromptMessage[] {
  return renderGuidedRefineMessages(input, initialGuidedRefineState(input));
}

export function fitGuidedRefineMessages(
  input: GuidedRefinePromptInput,
  options: PromptBuildOptions = {},
): PromptFitResult {
  const state = initialGuidedRefineState(input, options.repair);
  const steps: PromptFitStep<GuidedRefineState>[] = [
    {
      code: "guided:unselected_names_only",
      apply: (current) => {
        if (current.unselectedNamesOnly || current.omitUnselectedCharacters) return false;
        current.unselectedNamesOnly = true;
        return true;
      },
    },
    {
      code: "guided:omit_unselected_characters",
      apply: (current) => {
        if (current.omitUnselectedCharacters) return false;
        current.omitUnselectedCharacters = true;
        return true;
      },
    },
    {
      code: "guided:omit_previous_writing_questions",
      apply: (current) => {
        if (current.omitPreviousWritingQuestions) return false;
        current.omitPreviousWritingQuestions = true;
        return true;
      },
    },
    {
      code: "guided:compact_previous_current_premise_tone",
      apply: (current) => {
        if (current.compactPremiseTone) return false;
        current.compactPremiseTone = true;
        return true;
      },
    },
    {
      code: "guided:cut_previous_selected_description_300",
      apply: (current) => {
        if (current.selectedDescriptionLimit === GUIDED_LIMITS.selectedDescriptionCut) return false;
        current.selectedDescriptionLimit = GUIDED_LIMITS.selectedDescriptionCut;
        return true;
      },
    },
    {
      code: "guided:compact_current_fields",
      apply: (current) => {
        if (current.currentFieldsCompacted) return false;
        current.currentFieldsCompacted = true;
        current.cut.omitWritingDirections = true;
        current.cut.premiseLimit = 300;
        current.cut.toneLimit = 300;
        current.cut.playerDescriptionLimit = 300;
        return true;
      },
    },
    {
      code: "guided:cut_feedback_500",
      apply: (current) => {
        if (current.feedback === null) return false;
        if (codePointLength(current.feedback) <= GUIDED_LIMITS.feedbackCut) return false;
        const cut = truncateCodePoints(current.feedback, GUIDED_LIMITS.feedbackCut);
        if (cut === current.feedback) return false;
        current.feedback = cut;
        return true;
      },
    },
  ];
  return fitPromptBySteps({
    state,
    render: (current) => renderGuidedRefineMessages(input, current),
    maxTokens: options.maxTokens ?? UNKNOWN_PROMPT_TOKEN_BUDGET,
    steps,
  });
}
