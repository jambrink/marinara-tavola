import { formatWorldTime, type WorldTime } from "../../core/world.ts";
import { readerHereNow } from "../../core/reader.ts";
import type { FactKind } from "../../core/limits.ts";
import {
  SPEAKER_LABEL_NOT_SPOKEN,
  SPEAKER_LABEL_NOT_SURE,
  labelledStoryParagraphs,
  worldDueLine,
} from "../pure.ts";
import { formatReaderTurnRoll } from "./page.ts";
import type {
  ReaderChapterCardView,
  ReaderPage,
  ReaderSceneView,
  ReaderStoryView,
  ReaderTurnView,
} from "./types.ts";

// Pure reader view-model derivations. Everything here reads only the current
// reader page data (and the already-public head Turn fields passed explicitly
// by the caller): no head-turn lookups for historical rows, no invented
// titles, and no prototype labels. Named-line and bookmark view helpers live
// in ./lines.ts.

export interface TurnChapterRef {
  story: number;
  chapter: number;
  key: string;
}

export interface ReaderChapterPage {
  key: string;
  story: number;
  chapter: number;
  chapters: number;
  storyEnd: boolean;
  turns: ReaderTurnView[];
  chapterCard: ReaderChapterCardView | null;
}

export interface PlaceRun {
  key: string;
  location: string;
  firstTurnId: string;
  lastTurnId: string;
  turnIds: string[];
  sub: string;
}

export interface RailChapterItem {
  key: string;
  chapter: number;
  label: string;
  current: boolean;
}

export interface RailStoryItem {
  story: number;
  label: string;
  holdsCurrent: boolean;
  chapters: RailChapterItem[];
}

export interface RailModel {
  stories: RailStoryItem[];
  onEarlierPage: boolean;
}

const PART_LABEL: Record<WorldTime["part"], string> = {
  morning: "Morning",
  afternoon: "Afternoon",
  evening: "Evening",
  night: "Night",
};

export function partLabel(part: WorldTime["part"]): string {
  return PART_LABEL[part] ?? part;
}

export function timeLabel(time: WorldTime): string {
  return formatWorldTime(time);
}

export function turnChapterRef(turn: ReaderTurnView): TurnChapterRef {
  const story = turn.chapterCard ? turn.chapterCard.story : turn.story.number;
  const chapter = turn.chapterCard ? turn.chapterCard.storyChapter : turn.story.chapter;
  return { story, chapter, key: `${story}:${chapter}` };
}

export function chapterCombinedTitle(story: number, chapter: number): string {
  return `Story ${story} · Chapter ${chapter}`;
}

export function pageTitle(page: ReaderChapterPage): string {
  return page.chapterCard?.title ?? chapterCombinedTitle(page.story, page.chapter);
}

// Flattens newest-first reader chunks into one oldest-first, deduplicated
// chain-ordered list. Adjacent chunks from the before cursor are contiguous on
// the parent chain, so reversing the chunk order restores exact reading order.
export function flattenReaderChunks(chunksNewestFirst: readonly ReaderPage[]): ReaderTurnView[] {
  const seen = new Set<string>();
  const out: ReaderTurnView[] = [];
  for (let i = chunksNewestFirst.length - 1; i >= 0; i -= 1) {
    const chunk = chunksNewestFirst[i];
    if (!chunk) continue;
    for (const turn of chunk.turns) {
      if (seen.has(turn.id)) continue;
      seen.add(turn.id);
      out.push(turn);
    }
  }
  return out;
}

// Groups loaded reader turns into chapter pages. A chapter-ending Turn belongs
// to the chapter it ends (its chapterCard names that chapter), while the next
// Turn opens the following chapter from its own stored story state.
export function buildChapterPages(chunksNewestFirst: readonly ReaderPage[]): ReaderChapterPage[] {
  const ordered = flattenReaderChunks(chunksNewestFirst);
  const pages: ReaderChapterPage[] = [];
  for (const turn of ordered) {
    const ref = turnChapterRef(turn);
    let current = pages[pages.length - 1];
    if (!current || current.key !== ref.key) {
      current = {
        key: ref.key,
        story: ref.story,
        chapter: ref.chapter,
        chapters: turn.story.chapters,
        storyEnd: false,
        turns: [],
        chapterCard: null,
      };
      pages.push(current);
    }
    current.turns.push(turn);
    if (turn.chapterCard) {
      current.chapterCard = turn.chapterCard;
      current.storyEnd = turn.chapterCard.storyEnd;
    }
  }
  return pages;
}

// Rail model: never shows chapters beyond the page on screen.
export function buildRailModel(pages: readonly ReaderChapterPage[], activePageKey: string | null): RailModel {
  if (pages.length === 0) return { stories: [], onEarlierPage: false };
  const foundIndex = pages.findIndex((page) => page.key === activePageKey);
  const activeIndex = foundIndex >= 0 ? foundIndex : pages.length - 1;
  const stories: RailStoryItem[] = [];
  for (let i = 0; i <= activeIndex && i < pages.length; i += 1) {
    const page = pages[i];
    if (!page) continue;
    let storyItem = stories[stories.length - 1];
    if (!storyItem || storyItem.story !== page.story) {
      storyItem = {
        story: page.story,
        label: `Story ${page.story}`,
        holdsCurrent: false,
        chapters: [],
      };
      stories.push(storyItem);
    }
    const current = i === activeIndex;
    if (current) storyItem.holdsCurrent = true;
    storyItem.chapters.push({
      key: page.key,
      chapter: page.chapter,
      label: `Chapter ${page.chapter}`,
      current,
    });
  }
  return { stories, onEarlierPage: activeIndex < pages.length - 1 };
}

export function placeRunsForTurns(turns: readonly ReaderTurnView[]): PlaceRun[] {
  const runs: Array<
    PlaceRun & { firstPart: WorldTime["part"]; lastPart: WorldTime["part"]; opening: boolean }
  > = [];
  for (const turn of turns) {
    const part = turn.scene.time.part;
    const last = runs[runs.length - 1];
    if (!last || last.location !== turn.scene.location) {
      runs.push({
        key: `${turn.scene.location}:${turn.id}`,
        location: turn.scene.location,
        firstTurnId: turn.id,
        lastTurnId: turn.id,
        turnIds: [turn.id],
        sub: "",
        firstPart: part,
        lastPart: part,
        opening: turn.kind === "opening",
      });
    } else {
      last.lastPart = part;
      last.lastTurnId = turn.id;
      last.turnIds.push(turn.id);
    }
  }
  return runs.map(({ firstPart, lastPart, opening, ...run }) => {
    const first = partLabel(firstPart);
    const range = firstPart === lastPart ? first : `${first} – ${partLabel(lastPart).toLowerCase()}`;
    return { ...run, sub: opening ? "Opening" : range };
  });
}

// Public Due line from this Turn's own reader projection. Unshown due records
// carry dueShownStoryPoint null in their stored state; a shown record or a new
// chapter's stamped record drops out automatically from current reader data.
export function readerDueLine(turn: ReaderTurnView | null | undefined): string | null {
  if (!turn) return null;
  return worldDueLine({
    facts: turn.hereNow.learned.map((fact) => ({
      id: fact.id,
      text: fact.text,
      status: "active",
      due: fact.due,
      dueShownStoryPoint: fact.dueShownStoryPoint,
    })),
    quests: turn.hereNow.quests.map((quest) => ({
      id: quest.id,
      title: quest.title,
      status: quest.status,
      due: quest.due,
      dueShownStoryPoint: quest.dueShownStoryPoint,
    })),
  });
}

export function learnedOnlyFacts(turn: ReaderTurnView) {
  return turn.hereNow.learned.filter(
    (fact) => fact.kind === "clue" || fact.kind === "injury" || fact.kind === "condition",
  );
}

export function owedFacts(turn: ReaderTurnView) {
  return turn.hereNow.learned.filter((fact) => fact.kind === "promise" || fact.kind === "debt");
}

// Facts first seen at this Turn within the loaded chain. At the oldest loaded
// Turn with more older pages unloaded, we cannot tell what is new, so return
// nothing rather than guessing from a partial window.
export function newlyLearnedFacts(
  turn: ReaderTurnView,
  allTurns: readonly ReaderTurnView[],
  hasOlderUnloaded: boolean,
) {
  const index = allTurns.findIndex((entry) => entry.id === turn.id);
  if (index <= 0) return hasOlderUnloaded ? [] : turn.hereNow.learned;
  const seen = new Set<string>();
  for (let i = 0; i < index; i += 1) {
    const prior = allTurns[i];
    if (!prior) continue;
    for (const fact of prior.hereNow.learned) seen.add(fact.id);
  }
  return turn.hereNow.learned.filter((fact) => !seen.has(fact.id));
}

const FACT_KIND_LABEL: Record<string, string> = {
  clue: "Learned",
  injury: "Hurt",
  condition: "Condition",
  promise: "Promised",
  debt: "Owed",
  possession: "Carrying",
};

export function factKindLabel(kind: string): string {
  return FACT_KIND_LABEL[kind] ?? "Learned";
}

export function turnMetaKindLabel(turn: ReaderTurnView): string {
  if (turn.kind === "opening") return "Opening";
  if (turn.kind === "roll") return "Roll";
  if (turn.kind === "back_off") return "Back off";
  return turn.action?.kind === "say" ? "Say" : "Do";
}

// Paragraph text with public static speaker labels attached right after each
// labelled quote. "Not spoken" and "Not sure" labels never invent an attribution
// name in exported text.
export function proseParagraphsWithSpeakerLabels(
  prose: string,
  speakerLabels: readonly { q: number; label: string }[],
): string[] {
  if (speakerLabels.length === 0) {
    return prose
      .split(/\n{2,}/u)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }
  const labelByQ = new Map(speakerLabels.map((entry) => [entry.q, entry.label]));
  return labelledStoryParagraphs(
    prose,
    speakerLabels.map((entry) => entry.q),
  ).map((paragraph) =>
    paragraph.pieces
      .map((piece) => {
        if (piece.labelAfterQ === null) return piece.text;
        const label = labelByQ.get(piece.labelAfterQ);
        if (!label || label === SPEAKER_LABEL_NOT_SPOKEN || label === SPEAKER_LABEL_NOT_SURE) {
          return piece.text;
        }
        return `${piece.text} (${label})`;
      })
      .join(""),
  );
}

// Body lines for copy and Markdown. Roll lines always come from the shared
// stored-roll formatter (format.line), the exact string shown on screen.
// Markdown leaves roll lines as plain paragraphs so the exported line equals
// format.line byte-for-byte on its own line. Miss outcomes (onMiss) are never
// included: prose comes only from the stored Turn prose.
export function turnExportLines(
  turn: ReaderTurnView,
  allTurns: readonly ReaderTurnView[],
  markdown: boolean,
): string[] {
  const lines: string[] = [];
  const rollFormat = turn.roll !== null ? formatReaderTurnRoll(turn, allTurns) : null;
  if (turn.kind === "roll" && rollFormat) {
    lines.push(rollFormat.line);
  } else if (turn.action) {
    const kind = turn.action.kind;
    if (kind === "say") {
      lines.push(markdown ? `> **You said:** "${turn.action.text}"` : `You said: "${turn.action.text}"`);
    } else {
      lines.push(markdown ? `> **You did:** ${turn.action.text}` : `You did: ${turn.action.text}`);
    }
    if (rollFormat) lines.push(rollFormat.line);
  }
  if (turn.kind === "back_off" && turn.backOff) {
    lines.push("You withdrew from the check. No dice were revealed.");
    if (turn.check?.onBackOff) lines.push(`Backing off: ${turn.check.onBackOff}`);
  }
  if (turn.prose.trim().length > 0) {
    lines.push(...proseParagraphsWithSpeakerLabels(turn.prose, turn.speakerLabels));
  }
  return lines;
}

export function turnPlainText(turn: ReaderTurnView, allTurns: readonly ReaderTurnView[]): string {
  const ref = turnChapterRef(turn);
  const header = `${chapterCombinedTitle(ref.story, ref.chapter)} · ${turn.scene.location} · ${timeLabel(turn.scene.time)}`;
  const body = turnExportLines(turn, allTurns, false);
  return [header, ...body].join("\n\n");
}

export function chapterMarkdown(page: ReaderChapterPage, allTurns: readonly ReaderTurnView[]): string {
  const out: string[] = [`## ${chapterCombinedTitle(page.story, page.chapter)}`];
  const byId = new Map(page.turns.map((turn) => [turn.id, turn]));
  for (const run of placeRunsForTurns(page.turns)) {
    const first = byId.get(run.firstTurnId);
    if (!first) continue;
    out.push(`### ${run.location} · ${timeLabel(first.scene.time)}`);
    for (const turnId of run.turnIds) {
      const turn = byId.get(turnId);
      if (!turn) continue;
      const lines = turnExportLines(turn, allTurns, true);
      if (lines.length > 0) out.push(...lines, "* * *");
    }
  }
  if (out[out.length - 1] === "* * *") out.pop();
  return out.join("\n\n");
}

export function pagesMarkdown(
  pages: readonly ReaderChapterPage[],
  allTurns: readonly ReaderTurnView[],
): string {
  return `${pages.map((page) => chapterMarkdown(page, allTurns)).join("\n\n")}\n`;
}

export function slugForFile(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "tavola-story";
}

// Result announcement from stored values only. Works identically in reduced
// motion / reduced-device modes: motion changes presentation, never the fact
// that the result is announced.
export function resultAnnouncementForTurn(
  turn: ReaderTurnView | null | undefined,
  allTurns: readonly ReaderTurnView[],
): string | null {
  if (!turn) return null;
  if (turn.roll) {
    const formatted = formatReaderTurnRoll(turn, allTurns);
    return formatted ? formatted.line : null;
  }
  if (turn.backOff) return "Backed off. No dice were revealed.";
  return null;
}

export function chapterAdvanceAnnouncement(
  next: TurnChapterRef,
  previous: TurnChapterRef | null,
): string | null {
  if (previous && previous.story === next.story && previous.chapter === next.chapter) return null;
  if (previous && previous.story !== next.story) return `Story ${next.story}, Chapter ${next.chapter}.`;
  return `Chapter ${next.chapter}.`;
}

export function pageNavigationAnnouncement(
  page: ReaderChapterPage,
  options: { toLive?: boolean; reducedMotion?: boolean } = {},
): string {
  // Compute from the target page's stored data, never from stale state before
  // setState. Reduced motion never suppresses the computed number.
  void options.reducedMotion;
  const label = `Story ${page.story}, Chapter ${page.chapter}.`;
  return options.toLive ? `Back to where you were. ${label}` : label;
}

// True only when the loaded reader chunks represent the current head tip and no
// head refresh or refresh failure is pending. Play uses this to keep Send and
// check resolution read-only while cached chunks lag behind headTurn.
export interface ReaderHeadCurrencyInput {
  loadedTipTurnId: string | null;
  headTurnId: string | null;
  loadedTurnCount: number;
  loading: boolean;
  errorPresent: boolean;
}

export function readerHeadTipReady(input: ReaderHeadCurrencyInput): boolean {
  return (
    !input.loading &&
    !input.errorPresent &&
    input.loadedTurnCount > 0 &&
    input.headTurnId !== null &&
    input.loadedTipTurnId === input.headTurnId
  );
}

// Earlier-page append guard. The response must still match the tip pinned by
// the newest loaded chunk and follow the oldest chunk's exact before cursor;
// already-loaded pages are never appended twice.
export function canAppendEarlierChunk(
  previous: readonly ReaderPage[],
  page: ReaderPage,
  expectedBeforeCursor: string,
  expectedTipTurnId: string | null,
): boolean {
  if (previous.length === 0) return false;
  if (previous[previous.length - 1]?.before !== expectedBeforeCursor) return false;
  if (expectedTipTurnId !== null && page.tipTurnId !== expectedTipTurnId) return false;
  return !previous.some(
    (entry) => entry.before === page.before && (entry.turns[0]?.id ?? null) === (page.turns[0]?.id ?? null),
  );
}

export function appendEarlierChunk(
  previous: ReaderPage[],
  page: ReaderPage,
  expectedBeforeCursor: string,
  expectedTipTurnId: string | null,
): ReaderPage[] {
  return canAppendEarlierChunk(previous, page, expectedBeforeCursor, expectedTipTurnId)
    ? [...previous, page]
    : previous;
}

// Returns reader chunks with speaker labels present only when labels are
// currently enabled. Never mutates the cached chunks, so switching Off and back
// On cannot corrupt the cache and copy/export reads the same gated turns.
export function chunksWithSpeakerLabels(chunks: readonly ReaderPage[], enabled: boolean): ReaderPage[] {
  if (enabled) return chunks.slice();
  return chunks.map((chunk) => ({
    ...chunk,
    turns: chunk.turns.map((turn) =>
      turn.speakerLabels.length === 0 ? turn : { ...turn, speakerLabels: [] },
    ),
  }));
}

export interface LiveCurrentHeadInput {
  id: string;
  kind: string;
  parentId?: string | null;
  storyPoint: number;
  stateAfter: {
    npcs: Parameters<typeof readerHereNow>[0]["npcs"];
    quests: Parameters<typeof readerHereNow>[0]["quests"];
    facts: readonly {
      id: string;
      text: string;
      kind?: FactKind | undefined;
      aboutId?: string | undefined;
      status: string;
      due: WorldTime | null;
      dueShownStoryPoint?: number | null | undefined;
    }[];
    scene: ReaderSceneView;
    story?: ReaderStoryView | undefined;
  };
}

// Current live UI projection for a correction head. The reader walk skips
// correction Turns, so the latest story row on screen can precede the corrected
// scene. This builds only the current scene/hereNow projection from the head
// Turn's public stateAfter; historical rows and prose stay untouched. Ordinary
// non-correction heads never project onto a mismatched cached story row. A
// correction projects only onto the base Turn it directly corrects (parentId)
// or once the reader tip is confirmed current.
export function liveCurrentReaderProjection(
  base: ReaderTurnView | null,
  head: LiveCurrentHeadInput | null,
  options?: { tipConfirmedCurrent?: boolean },
): ReaderTurnView | null {
  if (head === null || base === null) return base;
  // Non-correction heads never project onto a mismatched cached story row: keep
  // the base reader projection until reader data for that head is displayed.
  if (head.kind !== "correction") return base;
  // A correction projects onto the displayed base only when it directly
  // corrects that base Turn or when the reader tip is confirmed current.
  const appliesToBase =
    options?.tipConfirmedCurrent === true ||
    (typeof head.parentId === "string" && head.parentId !== null && head.parentId === base.id);
  if (!appliesToBase) return base;
  const facts = head.stateAfter.facts.flatMap((fact) =>
    fact.kind === undefined
      ? []
      : [
          {
            id: fact.id,
            text: fact.text,
            kind: fact.kind,
            ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
            status: fact.status,
            due: fact.due,
            ...(fact.dueShownStoryPoint !== undefined ? { dueShownStoryPoint: fact.dueShownStoryPoint } : {}),
          },
        ],
  );
  const scene: ReaderSceneView = {
    location: head.stateAfter.scene.location,
    presentIds: [...head.stateAfter.scene.presentIds],
    time: { day: head.stateAfter.scene.time.day, part: head.stateAfter.scene.time.part },
  };
  const hereNow = readerHereNow({
    npcs: head.stateAfter.npcs,
    presentIds: scene.presentIds,
    quests: head.stateAfter.quests,
    facts,
  });
  return {
    ...base,
    id: head.id,
    storyPoint: head.storyPoint,
    chapterCard: null,
    scene,
    story: head.stateAfter.story ? { ...head.stateAfter.story } : base.story,
    hereNow,
  };
}

// Maps already-resolved public projections onto reader rows while preserving
// each base row when no projection exists. The live stream calls this with its
// unfiltered rows so a concealed instant Turn keeps its action and staged card.
export function projectReaderTurns(
  turns: readonly ReaderTurnView[],
  projectedById: ReadonlyMap<string, ReaderTurnView>,
): ReaderTurnView[] {
  return turns.map((turn) => projectedById.get(turn.id) ?? turn);
}

// Applies a correction head's public scene/story/hereNow projection onto its
// base reader story Turn for Story so far, Find, and Welcome back while keeping
// base Turn ID, storyPoint, immutable prose/recap, and chapterCard identity so
// read marks and concealment still key to the exact story Turn read.
export function baseTurnsWithLiveCurrentProjection(
  baseTurns: readonly ReaderTurnView[],
  latestBaseTurn: ReaderTurnView | null,
  headTurnView: { kind: string } | null,
  liveCurrentTurn: ReaderTurnView | null,
): ReaderTurnView[] {
  if (
    !latestBaseTurn ||
    !headTurnView ||
    headTurnView.kind !== "correction" ||
    !liveCurrentTurn ||
    (liveCurrentTurn.scene === latestBaseTurn.scene && liveCurrentTurn.hereNow === latestBaseTurn.hereNow)
  ) {
    return baseTurns.slice();
  }
  const baseId = latestBaseTurn.id;
  return baseTurns.map((turn) =>
    turn.id === baseId
      ? {
          ...turn,
          scene: liveCurrentTurn.scene,
          story: liveCurrentTurn.story,
          hereNow: liveCurrentTurn.hereNow,
        }
      : turn,
  );
}

// The page-return bar belongs only to a real selected earlier page while a
// live page exists. Initial loading or an empty/failed reader shows loading or
// error state instead, never a no-op return control.
export function showPageReturnBar(
  currentPage: ReaderChapterPage | null,
  livePage: ReaderChapterPage | null,
): boolean {
  return currentPage !== null && livePage !== null && currentPage.key !== livePage.key;
}
