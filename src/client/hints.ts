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
    text: "Roll to try it, or Back off. The story goes on.",
    forcedText: "This roll cannot be avoided. Press Roll when ready.",
  },
  {
    id: "turn",
    where: "dock",
    kicker: "Your first turn",
    text: "Write what your character says or does below, pick Say or Do, then press Send. Nothing is sent until you press Send.",
    narrowText: "Tap Write below to open the box. Type what your character says or does, then press Send.",
  },
  {
    id: "here",
    where: "dock",
    kicker: "Here & Now",
    text: "Here & Now above the box shows the place, the time, and who is with you. Open it for details and notes.",
    narrowText: "The title and place bar at the top opens Here & Now. Tap it for details, people, and notes.",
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
    text: "You scrolled up to read earlier turns. Press the sign at the bottom of the story to return to the present.",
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

// Monotonic retirement union in table order. Never shrinks.
export function unionHintRetiredIds(a: readonly HintId[], b: readonly HintId[]): HintId[] {
  return HINT_TABLE.map((entry) => entry.id).filter((id) => a.includes(id) || b.includes(id));
}

// Merge an incoming write against fresh stored state before persisting.
// retiredIds are always unioned. On the same Turn the already-stored claim keeps
// its hintId so a stale writer never causes a same-Turn replacement. A null
// incoming pair never erases a stored pair.
export function mergeHintBrowserStates(
  stored: HintBrowserState,
  incoming: HintBrowserState,
): HintBrowserState {
  const retiredIds = unionHintRetiredIds(stored.retiredIds, incoming.retiredIds);
  if (stored.turnId !== null && stored.hintId !== null && stored.turnId === incoming.turnId) {
    return normalizeHintState({
      retiredIds,
      turnId: stored.turnId,
      hintId: stored.hintId,
    });
  }
  if (incoming.turnId !== null && incoming.hintId !== null) {
    return normalizeHintState({
      retiredIds,
      turnId: incoming.turnId,
      hintId: incoming.hintId,
    });
  }
  return normalizeHintState({
    retiredIds,
    turnId: stored.turnId,
    hintId: stored.hintId,
  });
}

// Cross-tab storage event merge into local React state: union retirements from
// the other tab immediately and adopt the stored canonical slot pair (external
// writes went through mergeHintBrowserStates, so stored slot is canonical).
export function mergeHintExternalIntoLocal(
  local: HintBrowserState,
  external: HintBrowserState,
): HintBrowserState {
  const retiredIds = unionHintRetiredIds(local.retiredIds, external.retiredIds);
  if (external.turnId !== null && external.hintId !== null) {
    return normalizeHintState({
      retiredIds,
      turnId: external.turnId,
      hintId: external.hintId,
    });
  }
  return normalizeHintState({
    retiredIds,
    turnId: local.turnId,
    hintId: local.hintId,
  });
}

// Plan a cross-tab storage event without writing storage directly in the merge
// helpers. repairStorage is true only when external storage lost a retirement
// local still holds; callers then persist through writeHintBrowserState (which
// re-reads and unions again and skips setItem when already equal), so writes
// strictly grow the finite retired set and converge without ping-pong loops.
export function planHintStorageEvent(
  local: HintBrowserState,
  external: HintBrowserState,
): { next: HintBrowserState; repairStorage: boolean } {
  const next = mergeHintExternalIntoLocal(local, external);
  const repairStorage = local.retiredIds.some((id) => !external.retiredIds.includes(id));
  return { next, repairStorage };
}

// Count actual distinct chapter pages/labels only. An older reader cursor within
// the same chapter never adds a chapter.
export function hintChapterCountForPages(pages: ReadonlyArray<{ story: number; chapter: number }>): number {
  const keys = new Set<string>();
  for (const page of pages) keys.add(`${page.story}:${page.chapter}`);
  return keys.size;
}

// Focus choice for a dismissed check hint: slim Roll when inline is clipped,
// otherwise inline Roll when visible in the scroller, otherwise story scroller.
export function chooseCheckHintFocusTarget(input: {
  inlineVisible: boolean;
  slimAvailable: boolean;
}): "slim" | "inline" | "scroller" {
  if (!input.inlineVisible && input.slimAvailable) return "slim";
  if (input.inlineVisible) return "inline";
  if (input.slimAvailable) return "slim";
  return "scroller";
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
  dockStripVisible: boolean;
  hereBarVisible: boolean;
  mastHereVisible: boolean;
  ideasControlAvailable: boolean;
  playerActCount: number;
  sceneRunCount: number;
  chapterCount: number;
  ideasOpen: boolean;
  ideasAuto: boolean;
  awayFromBottom: boolean;
  // True when the reader's active article on the live page is an earlier Turn
  // (not latestReaderTurn). Never true from initial framing or distance alone.
  readingEarlierTurn: boolean;
  wideRail: boolean;
}

// Relevance rules over React state. Non-check dock hints require canWriteNow so
// none steals a brand-new Turn's slot during an unsettled phase before a
// higher-priority hint's conditions settle. turn/scenes/chapters/records also
// share !readingEarlierTurn so none claims while the reader is viewing an earlier
// Turn or while activeTurnId is still catching up to a new head.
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
        (context.composerInputVisible || context.dockStripVisible) &&
        !context.readingEarlierTurn &&
        context.playerActCount === 0
      );
    case "here":
      return (
        context.isLiveView &&
        !context.pendingCheck &&
        (context.hereBarVisible || context.mastHereVisible) &&
        context.canWriteNow &&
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
      return (
        context.isLiveView && !context.pendingCheck && context.canWriteNow && !context.readingEarlierTurn
      );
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
  } else if (
    (id === "turn" || id === "here") &&
    (id === "turn" ? !context.composerInputVisible : !context.hereBarVisible) &&
    "narrowText" in entry &&
    entry.narrowText
  ) {
    text = entry.narrowText;
  } else if (
    id !== "turn" &&
    id !== "here" &&
    !context.wideRail &&
    "narrowText" in entry &&
    entry.narrowText
  ) {
    text = entry.narrowText;
  }
  return { id: entry.id, where: entry.where, kicker: entry.kicker, text };
}

export type HintTargetKey =
  | "check"
  | "composer-input"
  | "composer-send"
  | "dock-strip"
  | "here-bar"
  | "masthead-here"
  | "rail"
  | "your-story"
  | "story-so-far"
  | "marked"
  | "ideas-toggle"
  | "story-sign";

export function hintTargetKeys(id: HintId, context: HintContext): HintTargetKey[] {
  switch (id) {
    case "check":
      return ["check"];
    case "turn":
      return !context.composerInputVisible && context.dockStripVisible
        ? ["dock-strip"]
        : ["composer-input", "composer-send"];
    case "here":
      return context.hereBarVisible ? ["here-bar"] : ["masthead-here"];
    case "scenes":
    case "chapters":
      return context.wideRail ? ["rail"] : ["your-story"];
    case "records":
      return ["story-so-far", "marked"];
    case "ideas":
      return ["ideas-toggle"];
    case "reading":
      return ["story-sign"];
  }
}
