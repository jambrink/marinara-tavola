import type { Progress, ProgressLine, ProgressNode } from "../core/progress.ts";
import { storyChapterOf, type WorldTime } from "../core/world.ts";
import type { TurnDocument, TurnKind } from "../core/turn.ts";
import type { TavolaDocumentStore } from "./store.ts";

// Public named-line summaries for line pickers and the rail. Every field comes
// from the Progress index or the Turn's public fields (recap, location, time,
// story and chapter counters). No GM state, NPC notes, plans, or annotations
// ever reach a line summary.

export interface LineTurnSummaryView {
  turnId: string;
  storyPoint: number;
  kind: TurnKind;
  recap: string;
  location: string | null;
  time: WorldTime | null;
  story: number | null;
  storyChapter: number | null;
}

export interface LineSummaryView {
  id: string;
  name: string;
  forkTurnId: string;
  tipTurnId: string;
  fork: LineTurnSummaryView | null;
  tip: LineTurnSummaryView | null;
}

export interface LinesView {
  lines: LineSummaryView[];
  activeLineId: string | null;
  maxLines: number;
}

function summaryFromNodeAndTurn(
  node: ProgressNode | undefined,
  turn: TurnDocument | null,
  expectedTurnId: string,
): LineTurnSummaryView | null {
  if (!node) return null;
  if (turn === null) {
    return {
      turnId: expectedTurnId,
      storyPoint: node.storyPoint,
      kind: node.kind,
      recap: node.recap,
      location: null,
      time: null,
      story: null,
      storyChapter: null,
    };
  }
  return {
    turnId: turn.id,
    storyPoint: turn.storyPoint,
    kind: turn.kind,
    recap: turn.response.recap,
    location: turn.stateAfter.scene.location,
    time: {
      day: turn.stateAfter.time.day,
      part: turn.stateAfter.time.part,
    },
    story: turn.chapterCard ? turn.chapterCard.story : turn.stateAfter.plan.story,
    storyChapter: turn.chapterCard ? turn.chapterCard.storyChapter : storyChapterOf(turn.stateAfter.plan),
  };
}

// Bounded per-call cache: at most 2 * linesMax distinct Turn ids are read, each
// once, and reading never writes or moves the head.
export async function lineSummariesFor(
  progress: Progress | null,
  store: TavolaDocumentStore,
  campaignId: string,
  maxLines: number,
): Promise<LinesView> {
  const rawLines = progress?.lines ?? [];
  const nodeById = new Map((progress?.nodes ?? []).map((node) => [node.turnId, node]));
  const wanted = new Set<string>();
  for (const line of rawLines) {
    wanted.add(line.forkTurnId);
    wanted.add(line.tipTurnId);
  }
  const loaded = new Map<string, TurnDocument | null>();
  for (const turnId of wanted) {
    const read = await store.readTurn(turnId);
    const turn = read.ok && read.turn.campaignId === campaignId ? read.turn : null;
    loaded.set(turnId, turn);
  }
  const summaries: LineSummaryView[] = rawLines.map((line: ProgressLine) => ({
    id: line.id,
    name: line.name,
    forkTurnId: line.forkTurnId,
    tipTurnId: line.tipTurnId,
    fork: summaryFromNodeAndTurn(
      nodeById.get(line.forkTurnId),
      loaded.get(line.forkTurnId) ?? null,
      line.forkTurnId,
    ),
    tip: summaryFromNodeAndTurn(
      nodeById.get(line.tipTurnId),
      loaded.get(line.tipTurnId) ?? null,
      line.tipTurnId,
    ),
  }));
  return {
    lines: summaries,
    activeLineId: progress?.activeLineId ?? null,
    maxLines,
  };
}
