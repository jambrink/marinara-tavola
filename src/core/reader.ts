import type { FactKind, QuestKind, QuestStatus } from "./limits.ts";
import { paragraphIndexAtOffset, splitParagraphs } from "./paragraphs.ts";
import { findNameMatchStarts, scanQuoteSpans } from "./speaker-labels.ts";
import { truncateModelText } from "./text.ts";
import { isInactiveNpcStatus, type WorldTime } from "./world.ts";

// Pure reader logic: paged ancestor-walk planning over the Progress node index
// and the public-truth derivations the reader pages carry (introduction and
// arrival positions, per-turn Here & Now, quest first appearance). No I/O and
// no Node imports. Every derivation input is a public projection or
// server-internal stored state that never leaves the server: hidden GM fields
// never reach the response.
//
// Position derivations follow first-chain-Turn semantics: a marker emits
// exactly once, on the page that contains the first readable visible Turn
// where the person is known (introduction) or present (arrival). The caller
// supplies ancestor context computed from older Turns only, so a name never
// comes from a newer head and a marker is never a page-local guess.

// At most this many non-correction Turns on one reader page.
export const READER_PAGE_TURN_LIMIT = 25;

// The reader page byte cap, measured over the final projected turn views
// including their introduction labels. The server enforces it while assembling
// a page and always includes at least one Turn so pagination makes progress.
export const READER_PAGE_BYTE_CAP = 512 * 1024;

export interface ReaderWalkNode {
  turnId: string;
  parentId: string | null;
  kind: string;
  lost?: true;
}

export interface ReaderWalkPlan {
  // Node ids to load, in walk order (newest first). Corrections and lost nodes
  // are excluded; lost nodes are counted in skippedLost.
  turnIds: string[];
  // True when no collectable node exists beyond the planned window.
  reachedStart: boolean;
  // Lost nodes skipped during the walk.
  skippedLost: number;
}

export type ReaderWalkResult =
  { ok: true; plan: ReaderWalkPlan } | { ok: false; code: "tip_not_found" | "before_not_found" };

// Plans one reader page walk over the Progress node index. The walk starts at
// the tip node (inclusive) or, when a before cursor is given, at that node's
// parent (the cursor node itself is excluded), and follows parentId links
// backwards. Corrections are transparent copies and never collect; lost nodes
// are skipped and counted. The walk never moves the head and reads no Turn
// documents.
export function planReaderWalk(
  nodes: readonly ReaderWalkNode[],
  options: { tipTurnId: string | null; beforeTurnId?: string | null; limit: number },
): ReaderWalkResult {
  const byId = new Map(nodes.map((node) => [node.turnId, node]));
  const limit = Math.max(1, Math.floor(options.limit));
  let cursor: string | null;
  if (options.beforeTurnId !== undefined && options.beforeTurnId !== null) {
    const beforeNode = byId.get(options.beforeTurnId);
    if (!beforeNode) return { ok: false, code: "before_not_found" };
    cursor = beforeNode.parentId;
  } else {
    if (options.tipTurnId === null) {
      return { ok: true, plan: { turnIds: [], reachedStart: true, skippedLost: 0 } };
    }
    if (!byId.has(options.tipTurnId)) return { ok: false, code: "tip_not_found" };
    cursor = options.tipTurnId;
  }
  const turnIds: string[] = [];
  let skippedLost = 0;
  const visited = new Set<string>();
  let reachedStart = false;
  for (;;) {
    if (cursor === null || visited.has(cursor)) {
      reachedStart = true;
      break;
    }
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node) {
      reachedStart = true;
      break;
    }
    if (node.lost === true) {
      skippedLost += 1;
      cursor = node.parentId;
      continue;
    }
    if (node.kind === "correction") {
      cursor = node.parentId;
      continue;
    }
    turnIds.push(node.turnId);
    if (turnIds.length >= limit) {
      // Scan on without collecting to learn whether any collectable node
      // exists beyond this window.
      let scan: string | null = node.parentId;
      let more = false;
      while (scan !== null && !visited.has(scan)) {
        visited.add(scan);
        const next = byId.get(scan);
        if (!next) break;
        if (next.lost !== true && next.kind !== "correction") {
          more = true;
          break;
        }
        scan = next.parentId;
      }
      reachedStart = !more;
      break;
    }
    cursor = node.parentId;
  }
  return { ok: true, plan: { turnIds, reachedStart, skippedLost } };
}

// A public NPC projection as the derivations see it. Only fields the existing
// public views expose are present; wants, knows, nextAction, and summaries
// never reach these functions.
export interface ReaderDerivationNpc {
  id: string;
  name: string;
  knownToPlayer: boolean;
  status: string;
  role?: string;
  appearance?: string;
}

export interface ReaderPageTurnInput {
  turnId: string;
  kind: string;
  prose: string;
  npcs: readonly ReaderDerivationNpc[];
  presentIds: readonly string[];
  // Stored ready speaker rows for this Turn, unmasked. Server-internal only:
  // they locate arrival positions for people the player has not met yet, and
  // no raw row or unknown name is ever returned.
  speakerQuotes: readonly { q: number; speaker: string }[];
}

// Ancestor context for one reader page, computed by the server from older
// readable visible Turns only. Derivations never read newer state.
export interface ReaderChainContext {
  // NPC ids known at the nearest readable visible ancestor of the page's
  // oldest Turn. Known state is monotonic along the visible chain, so an NPC
  // known at the oldest page Turn but not at the anchor was first known on
  // this page; an NPC known at the anchor was first known before it.
  knownAtAnchor: ReadonlySet<string>;
  // True when no readable visible ancestor of the oldest page Turn exists.
  anchorIsChainStart: boolean;
  // NPC ids present at any readable visible ancestor of the page (the scan
  // runs back to the chain start until every candidate is resolved).
  presentBeforePage: ReadonlySet<string>;
}

// The zero-based index (oldest first) of the first page Turn whose public
// state knows the NPC, or null when no page Turn knows them.
export function firstKnownTurnIndex(turns: readonly ReaderPageTurnInput[], npcId: string): number | null {
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn === undefined) break;
    if (turn.npcs.some((npc) => npc.id === npcId && npc.knownToPlayer === true)) return index;
  }
  return null;
}

// The zero-based index (oldest first) of the first page Turn whose scene lists
// the NPC present, or null when no page Turn lists them.
export function firstPresentTurnIndex(turns: readonly ReaderPageTurnInput[], npcId: string): number | null {
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn === undefined) break;
    if (turn.presentIds.includes(npcId)) return index;
  }
  return null;
}

// The first-word mention term for a name: the first word when the name has
// more than one word and that word has at least 3 letters (players write
// "Mara", not "Mara Quell"). Single-word names already match in full.
function firstWordTerm(name: string): string | null {
  const normalized = name.trim().replace(/\s+/gu, " ");
  if (normalized.length === 0) return null;
  const words = normalized.split(" ");
  if (words.length < 2) return null;
  const first = words[0] ?? "";
  const letters = [...first].filter((char) => /\p{L}/u.test(char)).length;
  return letters >= 3 ? first : null;
}

// True when the text contains the name as a whole-word match, by full name or
// first-word term. Used to keep names out of labels while a person is unknown.
function labelContainsName(text: string, name: string): boolean {
  if (findNameMatchStarts(name, text).length > 0) return true;
  const term = firstWordTerm(name);
  return term !== null && findNameMatchStarts(term, text).length > 0;
}

// nameAt within one Turn: the paragraph where the name first appears, by
// whole-word full name, then first-word term, then the last paragraph of the
// Turn. Null when the Turn has no paragraphs.
export function nameParagraphInTurn(turn: ReaderPageTurnInput, name: string): number | null {
  const spans = splitParagraphs(turn.prose);
  if (spans.length === 0) return null;
  for (const span of spans) {
    if (findNameMatchStarts(name, span.text).length > 0) return span.index;
  }
  const term = firstWordTerm(name);
  if (term !== null) {
    for (const span of spans) {
      if (findNameMatchStarts(term, span.text).length > 0) return span.index;
    }
  }
  const last = spans[spans.length - 1];
  return last === undefined ? null : last.index;
}

// personAt within one Turn: the inline arrival paragraph. Opening Turns never
// carry an arrival. The paragraph of the first stored ready speaker quote
// attributed to the NPC wins (rows are unmasked server-internal state), then
// the full-name paragraph, and otherwise there is no inline arrival (margin
// presence stays turn-level).
export function arrivalParagraphInTurn(
  turn: ReaderPageTurnInput,
  npcId: string,
  name: string,
): number | null {
  if (turn.kind === "opening") return null;
  const spans = splitParagraphs(turn.prose);
  if (spans.length === 0) return null;
  const scan = scanQuoteSpans(turn.prose);
  if (scan.ok) {
    const rows = turn.speakerQuotes
      .filter((row) => row.speaker === npcId)
      .sort((left, right) => left.q - right.q);
    for (const row of rows) {
      const span = scan.spans.find((entry) => entry.q === row.q);
      if (!span) continue;
      const paragraphIndex = paragraphIndexAtOffset(spans, span.start);
      if (paragraphIndex !== null) return paragraphIndex;
    }
  }
  for (const span of spans) {
    if (findNameMatchStarts(name, span.text).length > 0) return span.index;
  }
  return null;
}

// The bound for a name-free fallback label cut from an appearance text.
export const READER_PERSON_LABEL_CODE_POINTS_MAX = 120;

// The name-free fallback label for a person whose name is not safe to show:
// the role, then the appearance cut to a bound, each rejected when it contains
// the name, and null when neither is safe. A name never appears while the
// person is unknown.
function safeFallbackLabel(npc: ReaderDerivationNpc): string | null {
  const role = typeof npc.role === "string" ? npc.role.trim() : "";
  if (role.length > 0 && !labelContainsName(role, npc.name)) return role;
  const appearance = typeof npc.appearance === "string" ? npc.appearance.trim() : "";
  if (appearance.length > 0 && !labelContainsName(appearance, npc.name)) {
    return truncateModelText(appearance, READER_PERSON_LABEL_CODE_POINTS_MAX);
  }
  return null;
}

// The label shown at a person position. When the name is safe at that position
// it is used; otherwise the name-free fallback applies and the position is
// omitted when no safe label exists.
export function readerPersonLabel(npc: ReaderDerivationNpc, nameSafe: boolean): string | null {
  if (nameSafe) return npc.name;
  return safeFallbackLabel(npc);
}

// True when the stored name may be shown at an arrival position. The name is
// safe when the person was already known before this page, or when the
// position is at or after the name's own first position on this page
// (nameAt semantics: a name appears only at/after its actual first-name
// position, so an arrival earlier in the same Turn keeps a name-free label).
function isNameSafeAtArrival(
  turns: readonly ReaderPageTurnInput[],
  context: ReaderChainContext,
  npcId: string,
  arrivalIndex: number,
  arrivalParagraph: number,
): boolean {
  const first = turns[0];
  if (first === undefined) return false;
  const knownAtStart = first.npcs.some((npc) => npc.id === npcId && npc.knownToPlayer === true);
  if (knownAtStart && context.knownAtAnchor.has(npcId)) return true;
  const knownIndex = firstKnownTurnIndex(turns, npcId);
  if (knownIndex === null) return false;
  const knownTurn = turns[knownIndex];
  if (knownTurn === undefined) return false;
  const npc = knownTurn.npcs.find((entry) => entry.id === npcId);
  if (!npc) return false;
  const nameParagraph = nameParagraphInTurn(knownTurn, npc.name);
  if (nameParagraph === null) return false;
  if (knownIndex < arrivalIndex) return true;
  if (knownIndex > arrivalIndex) return false;
  return arrivalParagraph >= nameParagraph;
}

export interface ReaderPersonPosition {
  npcId: string;
  turnId: string;
  paragraphIndex: number;
  kind: "introduced" | "arrives";
  label: string;
  // True when this Turn's public state knows the person (knownToPlayer).
  // Introduced positions are known by construction; arrival positions carry
  // the arrival Turn's known state. Never a name: label safety is unchanged,
  // so an unknown person's name never reaches the client through this flag.
  known: boolean;
}

// Derives the introduction and arrival positions for one reader page under
// first-chain-Turn semantics. An introduction emits exactly once, on the page
// containing the first readable visible Turn that knows the person; an arrival
// emits exactly once, on the page containing the first readable visible Turn
// that lists them present. Markers whose first Turn predates the page are
// suppressed via the ancestor context, never guessed from page-local data.
export function readerPersonPositions(
  turns: readonly ReaderPageTurnInput[],
  context: ReaderChainContext,
): ReaderPersonPosition[] {
  const positions: ReaderPersonPosition[] = [];
  if (turns.length === 0) return positions;
  const npcIds = new Set<string>();
  for (const turn of turns) {
    for (const npc of turn.npcs) npcIds.add(npc.id);
    for (const id of turn.presentIds) npcIds.add(id);
  }
  for (const npcId of npcIds) {
    const knownIndex = firstKnownTurnIndex(turns, npcId);
    if (knownIndex !== null) {
      // Known state is monotonic along the visible chain: first known on the
      // page when the index is past the oldest Turn, or when the ancestor
      // anchor does not know them (or no anchor exists).
      const emit = knownIndex > 0 || context.anchorIsChainStart || !context.knownAtAnchor.has(npcId);
      if (emit) {
        const turn = turns[knownIndex];
        const npc = turn?.npcs.find((entry) => entry.id === npcId);
        const paragraphIndex = turn && npc ? nameParagraphInTurn(turn, npc.name) : null;
        if (turn !== undefined && npc !== undefined && paragraphIndex !== null) {
          positions.push({
            npcId,
            turnId: turn.turnId,
            paragraphIndex,
            kind: "introduced",
            label: npc.name,
            known: npc.knownToPlayer === true,
          });
        }
      }
    }
    const presentIndex = firstPresentTurnIndex(turns, npcId);
    if (presentIndex !== null && !context.presentBeforePage.has(npcId)) {
      const turn = turns[presentIndex];
      const npc = turn?.npcs.find((entry) => entry.id === npcId);
      const paragraphIndex = turn && npc ? arrivalParagraphInTurn(turn, npcId, npc.name) : null;
      if (turn !== undefined && npc !== undefined && paragraphIndex !== null) {
        const nameSafe = isNameSafeAtArrival(turns, context, npcId, presentIndex, paragraphIndex);
        const label = readerPersonLabel(npc, nameSafe);
        if (label !== null) {
          positions.push({
            npcId,
            turnId: turn.turnId,
            paragraphIndex,
            kind: "arrives",
            label,
            known: npc.knownToPlayer === true,
          });
        }
      }
    }
  }
  return positions;
}

export interface ReaderHereNowPerson {
  id: string;
  // True when this Turn's public state knows the person; the name is present
  // only then. Unknown people carry a name-free label instead.
  known: boolean;
  name?: string;
  // Display label: the name when known, otherwise a safe name-free role or
  // bounded appearance. Never the name while unknown.
  label: string;
  // Raw role and appearance appear only while known. While unknown either
  // field can contain the name even when the label is safe, so both stay out.
  role?: string;
  appearance?: string;
  // Public fact texts about this person, from facts with aboutId only, and
  // only while known (fact text can name the person).
  notes: string[];
}

export interface ReaderHereNowQuest {
  id: string;
  title: string;
  kind: QuestKind;
  status: QuestStatus;
  objective: string;
  stakes?: string;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface ReaderHereNowFact {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface ReaderHereNowView {
  people: ReaderHereNowPerson[];
  quests: ReaderHereNowQuest[];
  learned: ReaderHereNowFact[];
  carrying: string[];
}

export interface ReaderHereNowInput {
  npcs: readonly ReaderDerivationNpc[];
  presentIds: readonly string[];
  quests: readonly {
    id: string;
    title: string;
    kind: QuestKind;
    status: QuestStatus;
    objective: string;
    stakes?: string;
    due: WorldTime | null;
    dueShownStoryPoint?: number | null;
  }[];
  facts: readonly {
    id: string;
    text: string;
    kind: FactKind;
    aboutId?: string;
    status: string;
    due: WorldTime | null;
    dueShownStoryPoint?: number | null;
  }[];
}

// Fact kinds that read as learned knowledge in Here & Now.
const LEARNED_FACT_KINDS: readonly FactKind[] = ["clue", "promise", "debt", "injury", "condition"];

// The per-turn Here & Now, derived only from that Turn's own public
// projection. Present people with a non-inactive status stay visible: known people carry this
// Turn's name, role, and appearance; unknown people carry only id, known:
// false, a safe name-free label (role, then bounded appearance), and empty
// notes, and are omitted when no safe label exists. Raw role and appearance
// are omitted while unknown because either can contain the name even when
// the label is safe. Person notes come from public facts with aboutId only,
// and only while known; NPC knows and keyword matching are never used. Quests
// are the open quests in this Turn's public state, so a quest appears from
// the first Turn whose public state contains it.
export function readerHereNow(input: ReaderHereNowInput): ReaderHereNowView {
  const present = new Set(input.presentIds);
  const people: ReaderHereNowPerson[] = [];
  for (const npc of input.npcs) {
    if (!present.has(npc.id)) continue;
    if (isInactiveNpcStatus(npc.status)) continue;
    if (npc.knownToPlayer === true) {
      const notes = input.facts
        .filter((fact) => fact.status === "active" && fact.aboutId === npc.id)
        .map((fact) => fact.text);
      people.push({
        id: npc.id,
        known: true,
        name: npc.name,
        label: npc.name,
        ...(npc.role !== undefined ? { role: npc.role } : {}),
        ...(npc.appearance !== undefined ? { appearance: npc.appearance } : {}),
        notes,
      });
      continue;
    }
    const label = safeFallbackLabel(npc);
    if (label === null) continue;
    people.push({
      id: npc.id,
      known: false,
      label,
      notes: [],
    });
  }
  const quests: ReaderHereNowQuest[] = input.quests
    .filter((quest) => quest.status === "offered" || quest.status === "active")
    .map((quest) => ({
      id: quest.id,
      title: quest.title,
      kind: quest.kind,
      status: quest.status,
      objective: quest.objective,
      ...(quest.stakes !== undefined ? { stakes: quest.stakes } : {}),
      due: quest.due,
      dueShownStoryPoint: quest.dueShownStoryPoint ?? null,
    }));
  const learned: ReaderHereNowFact[] = input.facts
    .filter((fact) => fact.status === "active" && LEARNED_FACT_KINDS.includes(fact.kind))
    .map((fact) => ({
      id: fact.id,
      text: fact.text,
      kind: fact.kind,
      ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      due: fact.due,
      dueShownStoryPoint: fact.dueShownStoryPoint ?? null,
    }));
  const carrying = input.facts
    .filter((fact) => fact.status === "active" && fact.kind === "possession")
    .map((fact) => fact.text);
  return { people, quests, learned, carrying };
}

// The zero-based index (oldest first) of the first turn whose public state
// contains the quest, or null when no given turn contains it.
export function firstQuestTurnIndex(
  turns: readonly { quests: readonly { id: string }[] }[],
  questId: string,
): number | null {
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn === undefined) break;
    if (turn.quests.some((quest) => quest.id === questId)) return index;
  }
  return null;
}
