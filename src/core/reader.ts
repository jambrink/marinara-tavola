import type { FactKind, QuestKind, QuestStatus } from "./limits.ts";
import { paragraphIndexAtOffset, splitParagraphs } from "./paragraphs.ts";
import { findNameMatchStarts, scanQuoteSpans } from "./speaker-labels.ts";
import { truncateModelText } from "./text.ts";
import type { WorldTime } from "./world.ts";

// Pure reader logic: paged ancestor-walk planning over the Progress node index
// and the public-truth derivations the reader pages carry (introduction and
// arrival positions, per-turn Here & Now, quest first appearance). No I/O and
// no Node imports. Every derivation input is a public projection: hidden GM
// fields never reach these functions.

// At most this many non-correction Turns on one reader page.
export const READER_PAGE_TURN_LIMIT = 25;

// The reader page byte cap, measured over the projected turn views. The server
// enforces it while assembling a page and always includes at least one Turn so
// pagination makes progress.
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
  // Masked ready speaker rows for this Turn (public tokens only).
  speakerQuotes: readonly { q: number; speaker: string }[];
}

// The zero-based index (oldest first) of the first turn whose public state
// knows the NPC, or null when no given turn knows them.
export function firstKnownTurnIndex(turns: readonly ReaderPageTurnInput[], npcId: string): number | null {
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn === undefined) break;
    if (turn.npcs.some((npc) => npc.id === npcId && npc.knownToPlayer === true)) return index;
  }
  return null;
}

// The zero-based index (oldest first) of the first turn whose scene lists the
// NPC present, or null when no given turn lists them.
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

function firstNameParagraphIndex(prose: string, name: string): number | null {
  const spans = splitParagraphs(prose);
  for (const span of spans) {
    if (findNameMatchStarts(name, span.text).length > 0) return span.index;
  }
  return null;
}

export interface ReaderTurnPosition {
  turnIndex: number;
  paragraphIndex: number;
}

// nameAt: the paragraph where the person's name first appears. The search
// starts at the first turn whose public state knows the NPC and uses
// whole-word matching: the full name first, then the first-word term, and
// finally the last paragraph of that turn. Null when no given turn knows the
// NPC or the turn has no paragraphs.
export function nameAt(turns: readonly ReaderPageTurnInput[], npcId: string): ReaderTurnPosition | null {
  const turnIndex = firstKnownTurnIndex(turns, npcId);
  if (turnIndex === null) return null;
  const turn = turns[turnIndex];
  if (turn === undefined) return null;
  const npc = turn.npcs.find((entry) => entry.id === npcId);
  if (!npc) return null;
  const spans = splitParagraphs(turn.prose);
  if (spans.length === 0) return null;
  const fullName = firstNameParagraphIndex(turn.prose, npc.name);
  if (fullName !== null) return { turnIndex, paragraphIndex: fullName };
  const term = firstWordTerm(npc.name);
  if (term !== null) {
    const termParagraph = firstNameParagraphIndex(turn.prose, term);
    if (termParagraph !== null) return { turnIndex, paragraphIndex: termParagraph };
  }
  const last = spans[spans.length - 1];
  return last === undefined ? null : { turnIndex, paragraphIndex: last.index };
}

// personAt: the inline arrival position for a person. The search starts at the
// first turn whose scene lists the NPC present; opening turns never carry an
// arrival. Within that turn the paragraph of the first ready stored speaker
// quote attributed to the NPC wins, then the full-name paragraph, and
// otherwise there is no inline arrival (margin presence stays turn-level).
export function personAt(turns: readonly ReaderPageTurnInput[], npcId: string): ReaderTurnPosition | null {
  const turnIndex = firstPresentTurnIndex(turns, npcId);
  if (turnIndex === null) return null;
  const turn = turns[turnIndex];
  if (turn === undefined) return null;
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
      if (paragraphIndex !== null) return { turnIndex, paragraphIndex };
    }
  }
  const npc = turn.npcs.find((entry) => entry.id === npcId);
  if (npc) {
    const nameParagraph = firstNameParagraphIndex(turn.prose, npc.name);
    if (nameParagraph !== null) return { turnIndex, paragraphIndex: nameParagraph };
  }
  return null;
}

// The bound for a name-free fallback label cut from an appearance text.
export const READER_PERSON_LABEL_CODE_POINTS_MAX = 120;

// The label shown at a person position. At or after the person's first known
// turn the stored name is safe. Before it the label is the name-free role,
// then the appearance cut to a bound, and the position is omitted when
// neither exists. A name never appears before introduction.
export function readerPersonLabel(npc: ReaderDerivationNpc, knownAtTurn: boolean): string | null {
  if (knownAtTurn) return npc.name;
  const role = typeof npc.role === "string" ? npc.role.trim() : "";
  if (role.length > 0) return role;
  const appearance = typeof npc.appearance === "string" ? npc.appearance.trim() : "";
  if (appearance.length > 0) return truncateModelText(appearance, READER_PERSON_LABEL_CODE_POINTS_MAX);
  return null;
}

export interface ReaderPersonPosition {
  npcId: string;
  turnId: string;
  paragraphIndex: number;
  kind: "introduced" | "arrives";
  label: string;
}

// Derives the introduction and arrival positions for one reader page. A
// position is emitted only when it provably belongs to this page: the first
// known or present turn is not the oldest page turn, or the page provably
// reaches the chain start. Positions that may predate the page are omitted
// rather than guessed, so a name never comes from a newer head.
export function readerPersonPositions(
  turns: readonly ReaderPageTurnInput[],
  options: { reachesChainStart: boolean },
): ReaderPersonPosition[] {
  const positions: ReaderPersonPosition[] = [];
  const npcIds = new Set<string>();
  for (const turn of turns) {
    for (const npc of turn.npcs) npcIds.add(npc.id);
    for (const id of turn.presentIds) npcIds.add(id);
  }
  for (const npcId of npcIds) {
    const knownIndex = firstKnownTurnIndex(turns, npcId);
    if (knownIndex !== null && (knownIndex > 0 || options.reachesChainStart)) {
      const at = nameAt(turns, npcId);
      const turn = at === null ? undefined : turns[at.turnIndex];
      const npc = turn?.npcs.find((entry) => entry.id === npcId);
      if (at !== null && turn !== undefined && npc !== undefined) {
        positions.push({
          npcId,
          turnId: turn.turnId,
          paragraphIndex: at.paragraphIndex,
          kind: "introduced",
          label: npc.name,
        });
      }
    }
    const presentIndex = firstPresentTurnIndex(turns, npcId);
    if (presentIndex !== null && (presentIndex > 0 || options.reachesChainStart)) {
      const at = personAt(turns, npcId);
      const turn = at === null ? undefined : turns[at.turnIndex];
      const npc = turn?.npcs.find((entry) => entry.id === npcId);
      if (at !== null && turn !== undefined && npc !== undefined) {
        const label = readerPersonLabel(npc, npc.knownToPlayer === true);
        if (label !== null) {
          positions.push({
            npcId,
            turnId: turn.turnId,
            paragraphIndex: at.paragraphIndex,
            kind: "arrives",
            label,
          });
        }
      }
    }
  }
  return positions;
}

export interface ReaderHereNowPerson {
  id: string;
  name: string;
  role?: string;
  appearance?: string;
  // Public fact texts about this person, from facts with aboutId only.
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
}

export interface ReaderHereNowFact {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  due: WorldTime | null;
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
  }[];
  facts: readonly {
    id: string;
    text: string;
    kind: FactKind;
    aboutId?: string;
    status: string;
    due: WorldTime | null;
  }[];
}

// Fact kinds that read as learned knowledge in Here & Now.
const LEARNED_FACT_KINDS: readonly FactKind[] = ["clue", "promise", "debt", "injury", "condition"];

// The per-turn Here & Now, derived only from that turn's own public
// projection. People appear only after introduction (knownToPlayer at this
// turn) and carry this turn's role and appearance, never a stale free-form
// summary. Person notes come from public facts with aboutId only; NPC knows
// and keyword matching are never used. Quests are the open quests in this
// turn's public state, so a quest appears from the first turn whose public
// state contains it.
export function readerHereNow(input: ReaderHereNowInput): ReaderHereNowView {
  const present = new Set(input.presentIds);
  const people: ReaderHereNowPerson[] = [];
  for (const npc of input.npcs) {
    if (!present.has(npc.id)) continue;
    if (npc.knownToPlayer !== true) continue;
    if (npc.status !== "active") continue;
    const notes = input.facts
      .filter((fact) => fact.status === "active" && fact.aboutId === npc.id)
      .map((fact) => fact.text);
    people.push({
      id: npc.id,
      name: npc.name,
      ...(npc.role !== undefined ? { role: npc.role } : {}),
      ...(npc.appearance !== undefined ? { appearance: npc.appearance } : {}),
      notes,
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
    }));
  const learned: ReaderHereNowFact[] = input.facts
    .filter((fact) => fact.status === "active" && LEARNED_FACT_KINDS.includes(fact.kind))
    .map((fact) => ({
      id: fact.id,
      text: fact.text,
      kind: fact.kind,
      ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      due: fact.due,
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
