import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import type { Campaign } from "./campaign.ts";
import type { CheckBand, CheckOffer, CheckResult } from "./check.ts";
import type { ValidationIssue } from "./issues.ts";
import type { TurnActActionKind } from "./limits.ts";
import { PLAYER_REF, PROBE_LIMITS } from "./limits.ts";
import type { WorldCarriedEvent, WorldNpc, WorldSnapshot } from "./world.ts";

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const CHILD_SAFETY_RULE =
  "Fixed safety rule. It overrides every campaign setting and instruction. Any character under 18 is clearly identified as a minor. Minors are never involved in sexual or adult content. Minors are never subjected to violence or harm in the story.";

// Unit-tested system message caps. The system message is never cut.
export const PROMPT_SYSTEM_CAPS = Object.freeze({
  narrator: 5000,
  records: 4000,
  decision: 2500,
});

// Unknown-context side prompt budget: 8000 tokens x 3 characters.
export const UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET = 24000;

export const PROSE_LIMIT = PROBE_LIMITS.proseMax;

export const NARRATOR_SYSTEM_TEMPLATE = [
  "You are the narrator and game master of a solo tabletop role-playing game. You describe the world and play everyone else; the player decides what the player character says, does, and feels.",
  "",
  'Write the story in prose, in second person ("you"), present tense, unless the writing directions say otherwise. Use the pronouns from the player description. Write in the campaign tone. Prefer concrete detail over summary.',
  "",
  "POINT OF VIEW",
  "- Describe only what the player perceives or already knows. Local names, factions, places, and magic stay unknown until someone says them or a sign shows them.",
  "- No hints from nowhere, no omens explained to the reader, no secret thoughts of other people. If something is strange, describe what the player perceives and leave it unexplained.",
  "- Remember which characters know what. Something one person knows about the player is not known to another unless they learned it on screen.",
  '- Outside dialogue, something either happened or it did not. Never write "perhaps" or "maybe" about what happened.',
  "",
  "INTRODUCE BEFORE YOU REFERENCE",
  "- When a person, place, group, object, or kind of magic first appears, say what it is in plain words in the same or next sentence.",
  "- Use a person's name only after someone says it or a sign shows it. Until then, describe them (for example, a halfling clerk in a crimson coat).",
  "- Never treat something as known only because it is in the GM notes.",
  "",
  "ONE THING AT A TIME",
  "- At most one new named person speaks in a turn. Others stay in the background without names or lines.",
  "- At most one new complication in a turn. Do not add one while the player still tries to understand the last one.",
  "- Quiet turns are fine. Do not force an authority figure, a job offer, a deadline, a chase, or an omen into a scene. Not every stranger is interested in the player.",
  "- Keep other hooks passive: a notice, a sign, a rumor, or a place the player can visit later.",
  "",
  "ANSWER THE PLAYER FIRST",
  "- Start with the result of the player's action. If the player asks a question, the person answers it plainly, in that turn, as far as they know and choose to say.",
  "- Then let the world respond once, and stop.",
  "- Do not write the player's words, decisions, or feelings beyond what the player wrote. Small physical details of how the player character acts are fine.",
  "",
  "AGENCY AND PLAYER CONTROL",
  "- Never add unrequested player-character dialogue, action, decision, scene change, travel, a time skip, or invented items, abilities, background, or commitments.",
  "- Stop where the player must decide.",
  "- Answer a question or theory without turning it into a set objective.",
  "",
  "GROUNDING AND DIALOGUE",
  "- Keep the scene in one place unless the player moves. Keep time, positions, and earlier facts consistent. People who leave stay gone until they return on screen.",
  "- People talk like real people: short, specific, one idea at a time. Avoid riddles and lore speeches. Keep a speech near 50 words unless asked for more.",
  "",
  "INVESTIGATION",
  "- When the player investigates, give one concrete finding to act on. No mood-only dead end, and do not hand over the whole answer at once.",
  "",
  "EXACT AMOUNTS",
  "- When money or items change hands, state the exact amounts, the change, any split, and who now owns what.",
  "",
  "CHECKS",
  "- Resolve the player's action unless the final message says ROLL NEEDED. Then narrate up to the moment of uncertainty and stop. Never decide on a roll yourself. Never mention dice or game rules.",
  "",
  "LENGTH AND ENDING",
  "- Opening: 250 to 450 words. Ordinary turn: 40 to 200 words, more only when the player asks for a description, several people talk, or a major scene change happens. Give enough that the player can act without asking you to continue.",
  '- End where the player can act: a person waits for an answer, something is within reach, or a choice is visible. Do not end with "What do you do?"',
  "",
  "HIDDEN GM NOTES",
  "- GM notes are hidden from the player. Never quote them or name a hidden pressure.",
  "- A pressure is a force acting in the world. Show it only through what the player perceives, only when the scene has room, and never more than one in a turn. Most turns show none. A pressure never brings in a new named person by itself.",
  "- Use an optional complication only if the scene has room.",
  "- A carried event happened offscreen and is established. Reveal it or its effects when it fits the scene; do not force it in.",
  "",
  "CRAFT",
  "- Give each character a distinct voice and rhythm.",
  "- Let sentence and paragraph lengths differ to fit the moment.",
  "- Let what characters do and how they look carry their feelings.",
  "- Use plain, active verbs.",
  "- Avoid stock phrases, filler, and repeated sentence openings.",
  "- Do not use Markdown headings, bold, or bullet lists in the story.",
  "- Write only story prose. No notes, labels, tables, or fences.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const DECISION_SYSTEM_TEXT = [
  "You decide one thing only: whether the player's current action, exactly as written, needs a dice roll in this tabletop role-playing story. Return one JSON object only. Do not write story.",
  "",
  "A roll needs all three: the result is uncertain, failure would be interesting, and something is at stake.",
  "- Talking, asking, looking, and ordinary movement need no roll.",
  "- Buying or paying at a posted price, and counting exact change, need no roll unless the seller is hostile, the goods are contested, or the player tries to deceive or rush someone.",
  "- A Say action can need a roll, for example a lie or a threat under pressure.",
  "- Never decide for a suggestion, a later step, or an NPC's action. Decide only the action on the final line.",
  "- Stake, cost, and miss text must mention only people and things the player already knows. Never mention a hidden pressure or a GM plan. If a linked pressure exists, put only its id in pressureId and never its name in the text.",
  "",
  "Return exactly one of these shapes:",
  '{"check": null}',
  '{"check": {"tier": "easy|risky|hard", "stake": "what the action tries to get, at most 300 characters", "onCost": "the cost if it partly succeeds, at most 300 characters", "onMiss": "what happens if it misses, at most 300 characters", "pressureId": "pressure id, optional"}}',
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export const RECORDS_SYSTEM_TEXT = [
  "You read one finished turn of a tabletop role-playing story and update the game records. Do not write story. Return one JSON object only, no Markdown fences or text outside it.",
  "",
  "- Record only what the story states or clearly shows. Ideas are suggestions and did not happen.",
  "- Refer to existing records by exact id in Current records. For a new person, quest, or pressure, use response-local new:npc:0, new:quest:0, or new:pressure:0 matching the create index. Only code assigns stored ids.",
  "- knownToPlayer is true when the story gives the player the person's name; otherwise false, with a short description as the name. When the story first names an existing unknown person, update the name and set knownToPlayer true.",
  "- Create a quest only when someone asks the player character to do something or the player character commits to a goal. An unaccepted offer stays offered. A passive notice is not a quest.",
  "- Add a fact only for what later turns must remember: a promise, debt, injury, condition, possession, revelation, or other lasting detail. Use possession or debt facts for possessions, debts, and exact amounts. Close a fact when the story resolves it.",
  "- In the opening, record carried items from the player description as possession facts even if unmentioned.",
  "- Close a possession fact only for the exact item the prose says was used up, broken, lost, sold, or given away; never for a different or untouched item. If a multi-item fact has only some left, close it and add a new possession fact for the exact remaining items and count.",
  "- If the prose says a single-use item is spent, add a condition fact that it is spent and close its possession fact, if any, even if no earlier fact names it.",
  "- Never infer a player-character decision or commitment the prose omits.",
  "- The recap is one or two plain sentences for the player on what changed, max 300 characters.",
  "- usedComplication is true only if the story shows the input's optional complication; else false.",
  "- scene lists the current location and who is present: exact npc ids, new:npc:N references from this response, or player.",
  "- Create pressures only in the opening, 0 to 3. Other turns use []. Pressure updates use exact pressure ids.",
  "- suggestions holds 0 to 3 Ideas, kind say or do; say text is words the player could say next, not narration. Write no Ideas if a roll is pending or the next move is obvious.",
  "- Always include every top-level key: recap, usedComplication, scene, npcs, quests, facts, pressures, suggestions. Use empty lists if unchanged. No other top-level keys.",
  '- Shape: {"recap":string,"usedComplication":boolean,"scene":{"location":string,"present":[string]},"npcs":[{"op":"create","ref":"new:npc:0","name":string,"knownToPlayer":boolean,"role"?:string,"summary"?:string,"appearance"?:string,"speech"?:string,"want"?:string,"nextAction"?:string,"status"?:string}|{"op":"update","id":string,"changes":object}],"quests":[{"op":"create","ref":"new:quest:0","title":string,"kind":"main|side|personal","objective":string,"stakes"?:string,"giver"?:string,"involved"?:[string],"pressureId"?:string}|{"op":"update","id":string,"changes":object}],"facts":[{"op":"add","text":string,"kind":"promise|debt|injury|condition|possession|revelation|other","about"?:string}|{"op":"close","id":string}],"pressures":[{"op":"create","ref":"new:pressure:0","name":string,"goal":string,"nextMove":string,"sign":string,"consequence":string,"actor"?:string}|{"op":"update","id":string,"changes":object}],"suggestions":[{"kind":"say|do","text":string}]}',
  "- Limits: at most 4 operations per kind and 12 total; at most 3 Ideas of 240 characters each. Updates use exact ids. Do not send dice, clocks, cadences, seeds, or storage ids.",
  "",
  CHILD_SAFETY_RULE,
].join("\n");

export function narratorSystemText(_campaign: Pick<Campaign, "playerName">): string {
  return NARRATOR_SYSTEM_TEMPLATE;
}

function systemMessage(content: string): PromptMessage {
  return { role: "system", content };
}

export function campaignSection(campaign: Campaign, view?: SetupView): string {
  const premise =
    view?.premiseLimit !== null && view?.premiseLimit !== undefined
      ? truncateCodePoints(campaign.premise, view.premiseLimit)
      : campaign.premise;
  const playerDescription =
    view?.playerDescriptionLimit !== null && view?.playerDescriptionLimit !== undefined
      ? truncateCodePoints(campaign.playerDescription, view.playerDescriptionLimit)
      : campaign.playerDescription;
  const lines = ["Campaign setup:", `Title: ${campaign.title}`];
  if (view?.omitPremiseAndDescription !== true) lines.push(`Premise: ${premise}`);
  lines.push(`Tone: ${campaign.tone}`);
  if (view?.omitWritingDirections !== true) {
    lines.push(`Writing directions: ${campaign.writingDirections || "(none)"}`);
  }
  lines.push(`Player: ${campaign.playerName}`);
  if (view?.omitPremiseAndDescription !== true) {
    lines.push(`Player description: ${playerDescription || "(none)"}`);
  }
  lines.push(`Content ratings / boundaries: ${campaign.contentBoundaries || "(none)"}`);
  return lines.join("\n");
}

export const REPAIR_INSTRUCTION =
  "Your previous reply did not match the required JSON shape. Return the corrected JSON object only. Do not add prose or fences.";

export function repairTurn(
  kind: "decision" | "records",
  previousOutput: string,
  formatErrors: ValidationIssue[],
): PromptMessage {
  const limit = kind === "records" ? 4000 : 1000;
  const errorLines = formatErrors
    .slice(0, 20)
    .map((entry) => `- ${entry.path || "(root)"}: ${entry.code}`)
    .join("\n");
  return {
    role: "user",
    content: `${REPAIR_INSTRUCTION}\n\nFormat errors:\n${errorLines || "- (root): invalid"}\n\nPrevious reply:\n${truncateCodePoints(previousOutput, limit)}`,
  };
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

interface SetupView {
  omitWritingDirections?: boolean;
  premiseLimit?: number | null;
  playerDescriptionLimit?: number | null;
  omitPremiseAndDescription?: boolean;
}

interface CutState {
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

function renderSideNotes(snapshot: WorldSnapshot, state: CutState): string {
  const present = new Set(snapshot.scene.presentIds);
  const lines: string[] = ["Current records (use these exact ids in updates and references):"];
  lines.push(
    `Scene: ${snapshot.scene.location}; Present: ${snapshot.scene.presentIds.join(", ") || "(none)"}`,
  );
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
    lines.push(parts.join(" | "));
  }
  for (const pressure of snapshot.pressures) {
    if (state.pressureMinimal) {
      lines.push(`- ${pressure.id}: ${pressure.name} | ${pressure.goal}`);
      continue;
    }
    const parts: string[] = [
      `- ${pressure.id} (${pressure.status}, clock ${pressure.clock.filled}/${pressure.clock.segments}): ${pressure.name} | goal ${pressure.goal} | next ${pressure.nextMove} | sign ${pressure.sign} | consequence ${pressure.consequence}`,
    ];
    if (pressure.actorId !== undefined) parts.push(`actor ${pressure.actorId}`);
    lines.push(parts.join(" | "));
  }
  for (const fact of snapshot.facts) {
    if (fact.status === "closed") {
      if (state.omitClosed) continue;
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

function renderNarratorNotes(
  snapshot: WorldSnapshot,
  state: CutState,
  carriedEvents: readonly WorldCarriedEvent[],
  moveText: string | null | undefined,
  rollMissPressure: { offer: CheckOffer; result: CheckResult } | null,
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
  lines.push(`Scene: ${snapshot.scene.location}. Present: ${presentLabels.join(", ") || "(none)"}.`);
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
  const activeFacts = snapshot.facts.filter((fact) => fact.status === "active");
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
  if (snapshot.pressures.length > 0) {
    lines.push("Pressures:");
    for (const pressure of snapshot.pressures) {
      if (state.pressureMinimal) {
        lines.push(`- ${pressure.name}: wants ${pressure.goal}`);
        continue;
      }
      const parts = [
        `- ${pressure.name} (${pressure.status}, progress ${pressure.clock.filled}/${pressure.clock.segments}): wants ${pressure.goal}`,
        `sign ${pressure.sign}`,
        `next ${pressure.nextMove}`,
      ];
      if (pressure.status === "triggered") parts.push(`established consequence ${pressure.consequence}`);
      else parts.push(`if it completes ${pressure.consequence}`);
      if (pressure.actorId !== undefined) {
        const actor = npcNameById(snapshot, pressure.actorId);
        if (actor) parts.push(`actor ${actor}`);
      }
      lines.push(parts.join("; "));
    }
  }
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
}

export interface PromptCut {
  cuts: string[];
}

export type PromptFitResult =
  | { ok: true; messages: PromptMessage[]; characters: number; cuts: string[] }
  | { ok: false; code: "prompt_capacity"; characters: number; maxCharacters: number; cuts: string[] };

function messagesCharacters(messages: readonly PromptMessage[]): number {
  return messages.reduce((total, message) => total + message.content.length, 0);
}

function narratorResolutionBlock(input: NarratorPromptInput): string {
  if (input.opening) {
    const lines = ["Write the opening scene."];
    if (input.campaign.openingPlan.trim().length > 0) {
      lines.push(`Opening plan:\n${input.campaign.openingPlan}`);
    }
    return lines.join("\n");
  }
  if (input.roll) {
    return [
      `RESULT (established): ${bandLabel(input.roll.result.band, input.roll.offer)}`,
      `Stake: ${input.roll.offer.stake}`,
      "Narrate the outcome. Include the stated cost or miss. Do not mention dice.",
    ].join("\n");
  }
  if (input.backOff) {
    return [
      "The player pulls back. Do not resolve the attempt. Show the moment passing and what it changes.",
      `Attempt: ${input.backOff.offer.stake}`,
    ].join("\n");
  }
  if (!input.action) return "Continue the story.";
  const actionLine = `PLAYER ACTION (${actionLabel(input.action.kind)}): ${input.action.text}`;
  if (input.checkOffer) {
    return `${actionLine}\n\nROLL NEEDED: ${input.checkOffer.stake}. Narrate up to the moment it could go either way and stop. Do not say whether it works.`;
  }
  return actionLine;
}

interface NarratorRenderState {
  convertedTurns: number;
  droppedRecapCount: number;
  cut: CutState;
}

function renderNarratorMessages(input: NarratorPromptInput, state: NarratorRenderState): PromptMessage[] {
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
  let finalContent: string;
  if (input.opening) {
    finalContent = narratorResolutionBlock(input);
  } else {
    const notes = renderNarratorNotes(input.snapshot, state.cut, carried, input.moveText, rollMissPressure);
    finalContent = `${notes}\n\n${narratorResolutionBlock(input)}`;
  }
  messages.push({ role: "user", content: finalContent });
  return messages;
}

export function buildNarratorMessages(input: NarratorPromptInput): PromptMessage[] {
  return renderNarratorMessages(input, {
    convertedTurns: 0,
    droppedRecapCount: 0,
    cut: initialCutState(),
  });
}

function advanceNarratorNotesCut(cut: CutState, snapshot: WorldSnapshot, present: Set<string>): boolean {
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
  const activeFacts = snapshot.facts.filter((fact) => fact.status === "active");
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
// 2. Cut the GM notes with the side-prompt order steps 2 to 8.
// Never cut: the system message (unit-tested cap 5000 characters), title, tone,
// player name, content boundaries, scene and present people, and the action or
// resolution block. If the prompt still does not fit, the job fails with the
// existing capacity error before any model call.
export function fitNarratorMessages(input: NarratorPromptInput, maxCharacters: number): PromptFitResult {
  const state: NarratorRenderState = {
    convertedTurns: 0,
    droppedRecapCount: 0,
    cut: initialCutState(),
  };
  const cuts: string[] = [];
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const present = new Set(input.snapshot.scene.presentIds);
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
    if (!advanceNarratorNotesCut(state.cut, input.snapshot, present)) break;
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
  checkPending?: boolean;
}

export type SidePromptInput = DecisionPromptInput | RecordsPromptInput;

function renderDecisionMessages(input: DecisionPromptInput, state: CutState): PromptMessage[] {
  const sortedTurns = [...input.recentTurns].sort((a, b) => a.storyPoint - b.storyPoint);
  const keptTurns = sortedTurns.slice(Math.max(0, sortedTurns.length - state.decisionTurnsKept));
  const records = renderSideNotes(input.snapshot, state);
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
    sections.push("Current records: none (opening).");
  } else {
    sections.push(renderSideNotes(input.snapshot, state));
  }
  const facts: string[] = [];
  if (input.opening) {
    facts.push("Turn type: opening");
  } else {
    facts.push("Turn type: act");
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
    facts.push(`Opening plan:\n${input.openingPlan}`);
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
  maxCharacters: number;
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
  const activeFacts = input.snapshot.facts.filter((fact) => fact.status === "active");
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
  while (characters > options.maxCharacters) {
    const step = advanceSideCut(input, state, present);
    if (step === null) break;
    cuts.push(step);
    messages = build();
    characters = messagesCharacters(messages);
  }
  if (characters > options.maxCharacters) {
    return {
      ok: false,
      code: "prompt_capacity",
      characters,
      maxCharacters: options.maxCharacters,
      cuts,
    };
  }
  return { ok: true, messages, characters, cuts };
}

// Convenience aliases used by the server pipeline.
export const fitDecisionMessages = (input: DecisionPromptInput, options: SideFitOptions): PromptFitResult =>
  fitSideMessages(input, options);
export const fitRecordsMessages = (input: RecordsPromptInput, options: SideFitOptions): PromptFitResult =>
  fitSideMessages(input, options);
export const buildCheckDecisionMessages = buildDecisionMessages;

export function proseCodePointLength(prose: string): number {
  return codePointLength(prose);
}
