// First-time hints: one small fixed ordered table over obvious React state.
// No slot/priority framework. Browser-local state is only
// { retiredIds, turnId, hintId } in localStorage tavola:hints:v1.
// Pure module: no DOM, no React.

export const HINTS_STORAGE_KEY = "tavola:hints:v1";

export interface HintTableEntry {
  id: string;
  where: "dock" | "stream";
  kicker: string;
  text: string;
  forcedText?: string;
  narrowText?: string;
}

// Priority order is array order: check, turn, here, scenes, chapters, records,
// ideas, reading (r20 approved order).
export const HINT_TABLE = [
  {
    id: "check",
    where: "stream",
    kicker: "Your first roll",
    text: "The odds and what is at stake are below. Roll to try it, or Back off. The story goes on either way.",
    forcedText:
      "This roll cannot be avoided. Check the odds and stake below, then press Roll when you are ready.",
  },
  {
    id: "turn",
    where: "dock",
    kicker: "Your first turn",
    text: "Write what your character says or does below, pick Say or Do, then press Send. Nothing is sent until you press Send.",
  },
  {
    id: "here",
    where: "dock",
    kicker: "Here & Now",
    text: "Here & Now above the box shows the place, the time, and who is with you. Open it for details and notes.",
  },
  {
    id: "scenes",
    where: "dock",
    kicker: "A new place",
    text: "The story moved to a new place. Pick an earlier place in the left column to reread that scene.",
    narrowText:
      "The story moved to a new place. Open Your story below the box to go back to an earlier place.",
  },
  {
    id: "chapters",
    where: "dock",
    kicker: "Chapters",
    text: "The left column lists your stories and chapters. Pick an earlier chapter to reread it on its own page.",
    narrowText: "Your story below the box lists your chapters. Pick an earlier chapter to reread its page.",
  },
  {
    id: "records",
    where: "dock",
    kicker: "Your records",
    text: "Below the box, Story so far collects what happened and Marked keeps the moments you bookmark.",
  },
  {
    id: "ideas",
    where: "dock",
    kicker: "Ideas",
    text: "Ideas are suggestions from the GM. Choosing one fills the box so you can edit it before you send.",
  },
  {
    id: "reading",
    where: "dock",
    kicker: "Reading back",
    text: "You scrolled up to read earlier turns. Press Latest turn below to return to the present.",
  },
] as const satisfies readonly HintTableEntry[];

export type HintId = (typeof HINT_TABLE)[number]["id"];

const HINT_ID_SET: ReadonlySet<string> = new Set(HINT_TABLE.map((entry) => entry.id));
const HINT_ENTRY_BY_ID = new Map<string, (typeof HINT_TABLE)[number]>(
  HINT_TABLE.map((entry) => [entry.id, entry] as const),
);
const TURN_ID_MAX_CHARS = 160;

export interface HintBrowserState {
  retiredIds: HintId[];
  turnId: string | null;
  hintId: HintId | null;
}

export function isHintId(value: unknown): value is HintId {
  return typeof value === "string" && HINT_ID_SET.has(value);
}

export function emptyHintState(): HintBrowserState {
  return { retiredIds: [], turnId: null, hintId: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Whitelist parse. Only known hint IDs are accepted, retired IDs are deduplicated
// in table order, and turnId/hintId only exist together.
export function normalizeHintState(raw: unknown): HintBrowserState {
  const obj = isRecord(raw) ? raw : {};
  const retiredRaw = Array.isArray(obj.retiredIds) ? obj.retiredIds : [];
  const retiredIds = HINT_TABLE.map((entry) => entry.id).filter((id) => retiredRaw.includes(id));
  const turnId =
    typeof obj.turnId === "string" && obj.turnId.length > 0 && obj.turnId.length <= TURN_ID_MAX_CHARS
      ? obj.turnId
      : null;
  const hintId = isHintId(obj.hintId) ? obj.hintId : null;
  if (turnId === null || hintId === null) return { retiredIds, turnId: null, hintId: null };
  return { retiredIds, turnId, hintId };
}

export function parseHintBrowserState(raw: string | null): HintBrowserState {
  if (!raw) return emptyHintState();
  try {
    return normalizeHintState(JSON.parse(raw));
  } catch {
    return emptyHintState();
  }
}

export function serializeHintBrowserState(state: HintBrowserState): string {
  const clean = normalizeHintState(state);
  return JSON.stringify({
    retiredIds: clean.retiredIds,
    turnId: clean.turnId,
    hintId: clean.hintId,
  });
}

export function sameHintState(a: HintBrowserState, b: HintBrowserState): boolean {
  return (
    a.turnId === b.turnId &&
    a.hintId === b.hintId &&
    a.retiredIds.length === b.retiredIds.length &&
    a.retiredIds.every((id, index) => id === b.retiredIds[index])
  );
}

export interface HintContext {
  enabled: boolean;
  isPlayTab: boolean;
  isLiveView: boolean;
  slotTurnId: string | null;
  overlayOpen: boolean;
  pendingCheck: boolean;
  checkResolving: boolean;
  backOffAllowed: boolean;
  canWriteNow: boolean;
  composerBarVisible: boolean;
  composerInputVisible: boolean;
  hereBarVisible: boolean;
  ideasControlAvailable: boolean;
  playerActCount: number;
  sceneRunCount: number;
  chapterCount: number;
  ideasOpen: boolean;
  ideasAuto: boolean;
  awayFromBottom: boolean;
  readingEarlierTurn: boolean;
  wideRail: boolean;
}

function isRelevantUnretired(id: HintId, context: HintContext): boolean {
  if (!context.enabled || !context.isPlayTab || context.overlayOpen) return false;
  switch (id) {
    case "check":
      return context.isLiveView && context.pendingCheck && !context.checkResolving;
    case "turn":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        context.canWriteNow &&
        context.composerInputVisible &&
        !context.readingEarlierTurn &&
        context.playerActCount === 0
      );
    case "here":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        context.hereBarVisible &&
        !context.readingEarlierTurn &&
        context.playerActCount >= 1
      );
    case "scenes":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        context.canWriteNow &&
        !context.readingEarlierTurn &&
        context.sceneRunCount >= 2
      );
    case "chapters":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        context.canWriteNow &&
        !context.readingEarlierTurn &&
        context.chapterCount >= 2
      );
    case "records":
      return context.isLiveView && !context.pendingCheck;
    case "ideas":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        context.canWriteNow &&
        context.composerBarVisible &&
        context.ideasControlAvailable &&
        context.ideasOpen &&
        !context.ideasAuto
      );
    case "reading":
      return (
        context.isLiveView && !context.pendingCheck && (context.awayFromBottom || context.readingEarlierTurn)
      );
  }
}

export function isHintRelevant(id: HintId, retiredIds: readonly HintId[], context: HintContext): boolean {
  if (retiredIds.includes(id)) return false;
  return isRelevantUnretired(id, context);
}

// First relevant hint takes the Turn. Once a hint has claimed turnId, no other
// hint can replace it on that Turn. If the claimed hint becomes irrelevant (page
// or phase changed), it hides and the Turn slot stays claimed with no
// replacement. Claiming only happens on a live Play Turn (slotTurnId non-null).
export function evaluateHintState(
  state: HintBrowserState,
  context: HintContext,
): { state: HintBrowserState; visibleHintId: HintId | null } {
  const clean = normalizeHintState(state);
  if (context.slotTurnId === null || context.slotTurnId.length === 0 || !context.enabled) {
    return { state: clean, visibleHintId: null };
  }
  if (clean.turnId !== context.slotTurnId || clean.hintId === null) {
    const pick = HINT_TABLE.find((entry) => isHintRelevant(entry.id, clean.retiredIds, context));
    if (!pick) return { state: clean, visibleHintId: null };
    const next: HintBrowserState = {
      retiredIds: clean.retiredIds,
      turnId: context.slotTurnId,
      hintId: pick.id,
    };
    return {
      state: next,
      visibleHintId: isHintRelevant(pick.id, next.retiredIds, context) ? pick.id : null,
    };
  }
  const claimed = clean.hintId;
  return {
    state: clean,
    visibleHintId: isHintRelevant(claimed, clean.retiredIds, context) ? claimed : null,
  };
}

// Using the taught feature or pressing Got it retires a hint permanently. The
// current Turn's slot stays with that hint so retiring never spawns a second
// hint on the same Turn.
export function retireHintInState(state: HintBrowserState, id: HintId): HintBrowserState {
  const clean = normalizeHintState(state);
  if (!isHintId(id)) return clean;
  if (clean.retiredIds.includes(id)) return clean;
  return { ...clean, retiredIds: [...clean.retiredIds, id] };
}

export interface HintViewModel {
  id: HintId;
  where: "dock" | "stream";
  kicker: string;
  text: string;
}

export function hintViewFor(id: HintId, context: HintContext): HintViewModel {
  const entry = HINT_ENTRY_BY_ID.get(id) ?? HINT_TABLE[0];
  let text: string = entry.text;
  if (id === "check" && !context.backOffAllowed && "forcedText" in entry && entry.forcedText) {
    text = entry.forcedText;
  } else if (!context.wideRail && "narrowText" in entry && entry.narrowText) {
    text = entry.narrowText;
  }
  return { id: entry.id, where: entry.where, kicker: entry.kicker, text };
}

export type HintTargetKey =
  | "check"
  | "composer-input"
  | "composer-send"
  | "here-bar"
  | "rail"
  | "your-story"
  | "story-so-far"
  | "marked"
  | "ideas-toggle"
  | "latest-turn";

export function hintTargetKeys(id: HintId, context: HintContext): HintTargetKey[] {
  switch (id) {
    case "check":
      return ["check"];
    case "turn":
      return ["composer-input", "composer-send"];
    case "here":
      return ["here-bar"];
    case "scenes":
    case "chapters":
      return context.wideRail ? ["rail"] : ["your-story"];
    case "records":
      return ["story-so-far", "marked"];
    case "ideas":
      return ["ideas-toggle"];
    case "reading":
      return ["latest-turn"];
  }
}
