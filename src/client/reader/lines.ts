import { codePointsAtMost } from "../../core/canonical.ts";
import { PROGRESS_LIMITS, type ProgressLine } from "../../core/progress.ts";
import type { LineSummaryView, LineTurnSummaryView } from "../api.ts";
import { chapterCombinedTitle, timeLabel, turnChapterRef } from "./model.ts";
import type { ReaderTurnView } from "./types.ts";

// Pure named-line and bookmark helpers for the Play reader. All values come
// from Progress line records, reader Turns, or server line summaries; nothing
// is invented and no control is rendered from prototype data.

export const LINES_MAX = PROGRESS_LIMITS.linesMax;
export const LINE_NAME_MAX_CODE_POINTS = PROGRESS_LIMITS.lineNameCodePointsMax;
export const MAIN_LINE_FALLBACK_NAME = "Main line";

export interface BookmarkFlagState {
  marked: boolean;
  revision: number | null;
}

export function bookmarkFlagMapFromTurns(
  turns: readonly ReaderTurnView[],
): Record<string, BookmarkFlagState> {
  const out: Record<string, BookmarkFlagState> = {};
  for (const turn of turns) {
    out[turn.id] = { marked: turn.bookmarked, revision: turn.bookmarkRevision };
  }
  return out;
}

export function bookmarkFlagFor(
  map: Readonly<Record<string, BookmarkFlagState>>,
  turnId: string,
  fallback?: { marked: boolean; bookmarkRevision: number | null },
): BookmarkFlagState {
  const found = map[turnId];
  if (found) return found;
  if (fallback) return { marked: fallback.marked, revision: fallback.bookmarkRevision };
  return { marked: false, revision: null };
}

export function activeProgressLine(
  lines: readonly ProgressLine[],
  activeLineId: string | null,
): ProgressLine | null {
  if (activeLineId === null) return null;
  return lines.find((line) => line.id === activeLineId) ?? null;
}

export function activeLineDisplayName(lines: readonly ProgressLine[], activeLineId: string | null): string {
  return activeProgressLine(lines, activeLineId)?.name ?? MAIN_LINE_FALLBACK_NAME;
}

export function branchTurnLabel(storyPoint: number | null | undefined): string {
  return storyPoint !== null && storyPoint !== undefined && Number.isInteger(storyPoint)
    ? `Story point ${storyPoint}`
    : "this turn";
}

export function defaultBranchNameFor(storyPoint: number | null | undefined): string {
  const base = branchTurnLabel(storyPoint);
  const candidate = `From ${base}`;
  return codePointsAtMost(candidate, LINE_NAME_MAX_CODE_POINTS) ? candidate : "New line";
}

export function normalizeBranchNameInput(
  raw: string,
  fallback: string,
): { ok: true; name: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  const name = trimmed.length === 0 ? fallback : trimmed;
  if (!codePointsAtMost(name, LINE_NAME_MAX_CODE_POINTS)) {
    return {
      ok: false,
      error: `Line names keep at most ${LINE_NAME_MAX_CODE_POINTS} characters. Shorten the name; nothing was cut.`,
    };
  }
  return { ok: true, name };
}

export interface LineActionAvailability {
  canRun: boolean;
  atCap: boolean;
  reason: string | null;
}

export function branchActionAvailability(input: {
  fromTurnLoaded: boolean;
  turnJobActive: boolean;
  sending: boolean;
  resolutionJobActive: boolean;
  actionBusy: boolean;
  lineCount: number;
  linesMax?: number;
}): LineActionAvailability {
  if (!input.fromTurnLoaded) {
    return { canRun: false, atCap: false, reason: "That turn is not loaded yet." };
  }
  if (input.turnJobActive || input.sending || input.resolutionJobActive) {
    return {
      canRun: false,
      atCap: false,
      reason: "Finish or cancel the turn in progress before starting a line.",
    };
  }
  if (input.actionBusy) {
    return { canRun: false, atCap: false, reason: "Changing lines. Your choice is being saved." };
  }
  const max = input.linesMax ?? LINES_MAX;
  if (input.lineCount >= max) {
    return {
      canRun: false,
      atCap: true,
      reason: `This campaign has ${max} lines, the limit. You can still read and switch between your existing lines, but a new line cannot be started.`,
    };
  }
  return { canRun: true, atCap: false, reason: null };
}

export function lineSwitchAvailability(input: {
  isCurrent: boolean;
  turnJobActive: boolean;
  sending: boolean;
  resolutionJobActive: boolean;
  actionBusy: boolean;
}): { canSelect: boolean; busyReason: string | null } {
  // The current line stays clickable so its row returns to the live page.
  if (input.isCurrent) return { canSelect: true, busyReason: null };
  if (input.turnJobActive || input.sending || input.resolutionJobActive) {
    return {
      canSelect: false,
      busyReason: "Finish or cancel the turn in progress before you switch lines.",
    };
  }
  if (input.actionBusy) {
    return { canSelect: false, busyReason: "Switching lines." };
  }
  return { canSelect: true, busyReason: null };
}

export function lineSwitchBusyReason(input: {
  turnJobActive: boolean;
  sending: boolean;
  resolutionJobActive: boolean;
  actionBusy: boolean;
}): string | null {
  return lineSwitchAvailability({ ...input, isCurrent: false }).busyReason;
}

function chapterLabelForPoint(story: number | null, storyChapter: number | null): string | null {
  if (story === null || storyChapter === null || story < 1 || storyChapter < 1) return null;
  return chapterCombinedTitle(story, storyChapter);
}

export function lineChapterKeyFromSummary(
  line: LineSummaryView,
  loadedTurns: readonly ReaderTurnView[],
): string | null {
  const loaded = loadedTurns.find((turn) => turn.id === line.tipTurnId);
  if (loaded) return turnChapterRef(loaded).key;
  if (line.tip && line.tip.story !== null && line.tip.storyChapter !== null) {
    return `${line.tip.story}:${line.tip.storyChapter}`;
  }
  return null;
}

// "Your other lines" on the rail names lines that sit in a different chapter
// from the page on screen (r20). Lines in the same chapter are on this book
// and remain one click away in Lines.
export function otherLinesForRail(
  summaries: readonly LineSummaryView[],
  activeLineId: string | null,
  currentPageKey: string | null,
  loadedTurns: readonly ReaderTurnView[],
): LineSummaryView[] {
  if (currentPageKey === null) return [];
  return summaries.filter((line) => {
    if (line.id === activeLineId) return false;
    const key = lineChapterKeyFromSummary(line, loadedTurns);
    return key === null || key !== currentPageKey;
  });
}

export interface LineDisplayInfo {
  storyPoint: number | null;
  location: string | null;
  timeText: string | null;
  chapterText: string | null;
}

export function linePointDisplayInfo(
  summary: LineTurnSummaryView | null | undefined,
  turnId: string,
  loadedTurns: readonly ReaderTurnView[],
): LineDisplayInfo {
  const loaded = loadedTurns.find((turn) => turn.id === turnId);
  if (loaded) {
    const ref = turnChapterRef(loaded);
    return {
      storyPoint: loaded.storyPoint,
      location: loaded.scene.location || null,
      timeText: timeLabel(loaded.scene.time),
      chapterText: chapterCombinedTitle(ref.story, ref.chapter),
    };
  }
  if (!summary) {
    return { storyPoint: null, location: null, timeText: null, chapterText: null };
  }
  return {
    storyPoint: summary.storyPoint,
    location: summary.location,
    timeText: summary.time ? timeLabel(summary.time) : null,
    chapterText: chapterLabelForPoint(summary.story, summary.storyChapter),
  };
}

export function lineRowSubText(
  line: LineSummaryView,
  loadedTurns: readonly ReaderTurnView[],
  options: { showChapter?: boolean } = {},
): string {
  const info = linePointDisplayInfo(line.tip, line.tipTurnId, loadedTurns);
  const parts: string[] = [];
  if (info.storyPoint !== null) parts.push(`At ${branchTurnLabel(info.storyPoint)}`);
  if (options.showChapter && info.chapterText) parts.push(info.chapterText);
  if (info.location) parts.push(info.location);
  if (info.timeText) parts.push(info.timeText);
  return parts.length > 0 ? parts.join(" · ") : "Stored line";
}

export function lineForkMetaText(
  line: LineSummaryView,
  index: number,
  active: boolean,
  loadedTurns: readonly ReaderTurnView[],
): string {
  const forkInfo = linePointDisplayInfo(line.fork, line.forkTurnId, loadedTurns);
  const origin =
    index === 0 && line.name === MAIN_LINE_FALLBACK_NAME
      ? "First line"
      : forkInfo.storyPoint !== null
        ? `From ${branchTurnLabel(forkInfo.storyPoint)}`
        : "Line";
  return active ? `${origin} · open now` : origin;
}

export function otherLineChapterCaption(
  line: LineSummaryView,
  loadedTurns: readonly ReaderTurnView[],
): string {
  const info = linePointDisplayInfo(line.tip, line.tipTurnId, loadedTurns);
  return info.chapterText ? `in ${info.chapterText}` : "in another chapter";
}

export function branchLaterTurnCount(fromTurnId: string, allTurns: readonly ReaderTurnView[]): number | null {
  const index = allTurns.findIndex((turn) => turn.id === fromTurnId);
  if (index < 0) return null;
  return Math.max(0, allTurns.length - 1 - index);
}

export function branchExplainText(input: {
  fromLabel: string;
  activeLineName: string;
  laterCount: number | null;
  fromEarlierPage: boolean;
}): string {
  const { fromLabel, activeLineName, laterCount, fromEarlierPage } = input;
  if (laterCount !== null && laterCount > 0) {
    const countText = `The ${laterCount} turn${laterCount === 1 ? "" : "s"} after this turn stay on ${activeLineName}, stored.`;
    return fromEarlierPage
      ? `${countText} You carry on from ${fromLabel} on a new line; its rail stops at the chapters it reaches, and you can move back at any time.`
      : `${countText} You carry on from ${fromLabel} on a new line, and you can move back at any time.`;
  }
  if (laterCount === 0) {
    return `${activeLineName} is also at ${fromLabel}. Your next turn decides where the two lines part; you can move between them at any time.`;
  }
  return fromEarlierPage
    ? `The new line goes on from ${fromLabel} in this earlier chapter. ${activeLineName} keeps its later chapters, stored, and the new line's rail follows the chapters it reaches.`
    : `The new line goes on from ${fromLabel}. ${activeLineName} keeps its later turns, stored.`;
}

// Lines leaving a turn: count lines whose forkTurnId is this turn. The chip
// label mirrors r20's "N lines from this turn" (forks plus the line carrying
// on through this turn).
export function forkLineCountAt(lines: readonly { forkTurnId: string }[], turnId: string): number {
  return lines.filter((line) => line.forkTurnId === turnId).length;
}

export function turnsUpToPage(
  allTurns: readonly ReaderTurnView[],
  currentPageTurns: readonly ReaderTurnView[],
): ReaderTurnView[] {
  const last = currentPageTurns[currentPageTurns.length - 1];
  if (!last) return [];
  const index = allTurns.findIndex((turn) => turn.id === last.id);
  return index >= 0 ? allTurns.slice(0, index + 1) : currentPageTurns.slice();
}
