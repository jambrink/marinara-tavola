import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PROBE_LIMITS } from "../../core/limits.ts";
import { CHAPTER_CARD_STORY_CONTINUE_TEXT, CHAPTER_CARD_STORY_END_LABEL } from "../../core/arcs.ts";
import {
  createLine,
  getLines,
  getReader,
  getTurnBookmark,
  patchTurnBookmark,
  selectLine,
  toMappedError,
  type ArtCommitResult,
  type CampaignDetailResponse,
  type LineSummaryView,
  type OpeningJobView,
  type TurnView,
} from "../api.ts";
import {
  EMPTY_FIND_RESULT,
  INSTANT_STAGED_ROLL_MS,
  LOOK_BOUNDARY_RATIO,
  LOOK_TURN_SETTLE_MS,
  PHONE_BAR_ANIMATE_MS,
  READ_AT_BOTTOM_PX,
  READING_LINE_RATIO,
  STAGE_READING_LINE_RATIO,
  addRevealedInstantTurnId,
  advanceReadMark,
  buildFindPool,
  buildWelcomeBackModel,
  choiceKindLabel,
  computeReadTurnIds,
  createFindTextCache,
  findTokensFor,
  formatElapsedTime,
  ideaChips,
  ideasControlVisible,
  initialBranchLineReadMark,
  initialPhoneBarState,
  initialScrollIntentState,
  instantRollNeedsStaging,
  interpolateToneVars,
  jobCancelAvailable,
  lastReadIndexOnChain,
  lastReadTurnExcluding,
  lineKeyForLineId,
  lookBoundaryIndexes,
  lookFadeProgress,
  lookTurnChangeAppliesInstantly,
  mergeReadLineMarks,
  noteLayoutScrollGuard,
  noteProgrammaticScroll,
  noteRealScrollInput,
  noteTouchScrollSession,
  phoneBarInertState,
  phoneBarReduce,
  phoneBarRampPx,
  phoneBarScrollProgress,
  phoneBarTargetP,
  readStateStorageKey,
  reduceScrollIntent,
  sameReadLineMark,
  clientError,
  pendingCheckBackOffAllowed,
  planOutputExhaustedNotice,
  playerSayDialogueLine,
  playerSayLine,
  publicCheckActionText,
  readTurnFlagsForChain,
  recordsFailureCorrectionTarget,
  recordsFailureNotice,
  recordsRecoveryRegenerateEligible,
  RECORDS_FAILURE_NOTICE_CODE,
  decideHeadMoveError,
  presenceChipAction,
  searchFindPool,
  selectLookBoundaryTurnId,
  selectLookTurn,
  selectSceneContextTurn,
  shortPlaceLabel,
  cancelSendFollowForNavigation,
  captureOrdinarySendFollow,
  decideArrivalRun,
  initialSendFollowState,
  noteSendFollowScroll,
  reconcileUnreadArrivedMarker,
  shouldFrameArrival,
  shouldShowWelcomeBack,
  signModel,
  signTimerHome,
  stepTurnJump,
  storyFocusLocator,
  storyFocusResolution,
  unreadArrivalSignEligible,
  waitingBlockAboveDockFade,
  sendRevealCheck,
  SEND_REVEAL_MAX_RESCROLLS,
  SEND_REVEAL_MAX_TOTAL_RESCROLLS,
  PLAY_SUBVIEW_PLAY,
  RECORDS_SECTIONS,
  subviewForMenuDestination,
  type ArrivalBaseline,
  type ComposerDraftState,
  type FindItem,
  type FindSearchResult,
  type PhoneBarState,
  type PlaySubview,
  type ReadLineMark,
  type ScrollIntentState,
  type SendFollowState,
  type SignModel,
  type StoryFocusLocator,
  type WelcomeBackModel,
} from "../pure.ts";
import {
  bookmarkFlagFor,
  bookmarkFlagMapFromTurns,
  branchLaterTurnCount,
  branchTurnLabel,
  activeLineDisplayName,
  activeProgressLine,
  forkLineCountAt,
  otherLinesForRail,
  turnsUpToPage,
  LINES_MAX,
  type BookmarkFlagState,
} from "../reader/lines.ts";
import type { MappedError } from "../pure.ts";
import type { PublicCheckView } from "../../core/check.ts";
import {
  getSessionToken,
  patchLookPreferences,
  readComposerDraftForSlot,
  readHintBrowserState,
  readInstantReveals,
  readLineReadMark,
  readLookPreferences,
  readVisitStateForCampaign,
  writeHintBrowserState,
  writeInstantReveals,
  writeLineReadMark,
  writeVisitStateForCampaign,
} from "../storage.ts";
import { LOOK_PREFS_STORAGE_KEY, type LookPreferences } from "../preferences.ts";
import { useReducedMotion } from "../use-motion.ts";
import {
  HINTS_STORAGE_KEY,
  chooseCheckHintFocusTarget,
  evaluateHintState,
  hintChapterCountForPages,
  hintTargetKeys,
  hintViewFor,
  parseHintBrowserState,
  planHintStorageEvent,
  retireHintInState,
  sameHintState,
  type HintBrowserState,
  type HintContext,
  type HintId,
  type HintTargetKey,
  type HintViewModel,
} from "../hints.ts";
import { ArtLightbox, type ArtLightboxView } from "../art/art-lightbox.tsx";
import { figureLightboxStartingFailedUrls } from "../art/image-candidates.ts";
import { SlimCheckBar, PendingCheckPanel, StagedInstantCheckCard } from "../checks/pending-check.tsx";
import { RollResultBand, RollStamp } from "../checks/roll-result.tsx";
import { ModalSurface } from "../ui/modal-surface.tsx";
import { escapeEventTargetsHost } from "../ui/modal.ts";
import { useOverlayInert } from "../ui/use-overlay-inert.ts";
import {
  appendEarlierChunk,
  baseTurnsWithLiveCurrentProjection,
  buildChapterPages,
  buildRailModel,
  chapterCombinedTitle,
  chunksWithSpeakerLabels,
  liveCurrentReaderProjection,
  flattenReaderChunks,
  pageNavigationAnnouncement,
  chapterAdvanceAnnouncement,
  partLabel,
  pagesMarkdown,
  chapterMarkdown,
  readerDueLine,
  readerHeadTipReady,
  showPageReturnBar,
  resultAnnouncementForTurn,
  slugForFile,
  timeLabel,
  turnChapterRef,
  turnPlainText,
  projectReaderTurns,
  placeRunsForTurns,
  turnMetaKindLabel,
  type TurnChapterRef,
  canAppendEarlierChunk,
  type ReaderChapterPage,
} from "../reader/model.ts";
import type { ReaderPage, ReaderTurnView } from "../reader/types.ts";
import { copyTextToClipboard, downloadMarkdownFile } from "../reader/export-file.ts";
import { deriveHourTone, resolveThemeMode, THEME_STORAGE_KEY } from "../reader/tone.ts";
import { HintCard } from "./hints.tsx";
import { TurnNotesControl } from "./turn-notes.tsx";
import { SpeakerLabelStatus, StoryProse, type StoryProseSpeakerLabels } from "./shared.tsx";
import { WaitingDetails } from "./waiting-details.tsx";
import { MenuDrawerBody } from "./menu-drawer.tsx";
import { CorrectionDrawerBody, type CorrectionDrawerTarget } from "./correction-drawer.tsx";
import {
  HereNowDrawerBody,
  LookDrawerBody,
  PersonDrawerBody,
  PinnedNotesForTurn,
  RailBook,
  SceneHeadingView,
  type PortraitLightboxRequest,
} from "./play-drawers.tsx";
import { SpeakerFace, SpeakerPortrait } from "../art/portrait.tsx";
import { speakerFaceResolutionsByQuote } from "../art/speaker-face.ts";
import {
  aliasArtViewsToDisplayIds,
  artSourceTurnIdForRow,
  buildTurnArtPlan,
  correctionArtBindingFor,
  placeArtForSafeSceneTurn,
} from "../art/turn-art-source.ts";
import { useTurnArt } from "../art/use-turn-art.ts";
import { placeKeyForLocation, type ArtPlaceView } from "../../core/art.ts";
import { PLAYER_REF } from "../../core/limits.ts";
import { PaintDialog, type PaintDialogTarget } from "../art/paint-dialog.tsx";
import { paintingSavedAnnouncement } from "../art/paint-flow.ts";
import { measurePaintingOnce, type PaintingGrade } from "../art/painting-grade.ts";
import { autoTargetKey, type AutoPaintContext } from "../art/auto-controller.ts";
import {
  autoArtAssetIds,
  autoArtViewAssetKey,
  autoArtViewForHeadTurn,
  autoHeadTurnForContext,
  autoScrollCompDecision,
  type AutoScrollCompCapture,
  type AutoStatusAction,
} from "../art/auto-plan.ts";
import type { AutoPaintRootValue } from "../art/auto-root.ts";
import { autoStatusLineFor, useAutoControllerState } from "../art/auto-status.tsx";
import { FindBar, StorySoFarDrawerBody } from "./story-so-far.tsx";
import { WelcomeBackCard } from "./welcome-back.tsx";
import { BranchDrawerBody, LinesDrawerBody, MarkedDrawerBody } from "./story-lines-drawer.tsx";

const FIND_SEARCH_DEBOUNCE_MS = 80;
const FIND_ANNOUNCE_DEBOUNCE_MS = 260;
const FIND_ARCHIVE_PAGE_BUDGET = 80;
const VISIT_HEARTBEAT_MS = 5 * 60 * 1000;
// Window after load and jumps during which look-turn changes apply instantly.
const LOOK_INSTANT_WINDOW_MS = 500;

type DrawerEntry =
  | { kind: "here"; turnId: string }
  | { kind: "person"; turnId: string; personId: string }
  | { kind: "story-so-far" }
  | { kind: "rail" }
  | { kind: "look" }
  | { kind: "lines" }
  | { kind: "branch"; turnId: string }
  | { kind: "marked" }
  | { kind: "notes"; turnId: string }
  | { kind: "menu" }
  | { kind: "correction"; target: CorrectionDrawerTarget };

export interface SpeakerStatusProps {
  note: string | null;
  offersRetry: boolean;
  offersCheckAgain: boolean;
  onRetry: () => void;
  onCheckAgain: () => void;
}

export interface PlayReaderViewProps {
  campaignId: string;
  detail: CampaignDetailResponse;
  subview: PlaySubview;
  onSubviewChange: (subview: PlaySubview) => void;
  onBack: () => void;
  onAnnounce: (message: string) => void;
  historyContent: ReactNode;
  recordsContent: ReactNode;
  settingsContent: ReactNode;
  tavaSettingsContent: ReactNode;
  // A correction drawer target requested from outside this view (the History
  // records-failure Correct link). The drawer stack lives here, so the request
  // arrives as a prop and is acknowledged once the drawer opens.
  openCorrectionTarget?: CorrectionDrawerTarget | null;
  onOpenCorrectionTargetHandled?: () => void;
  gmNotesOn: boolean;
  correctionLocked: boolean;
  onCorrectionCommitted: (nextHeadTurnId: string) => Promise<void>;
  onRefreshHead: () => Promise<CampaignDetailResponse | null>;
  historyEpoch: number;
  speakerProseLabels: StoryProseSpeakerLabels | null;
  speakerConnectionId: string | null;
  liveActionReadyRef?: { current: boolean };
  // PlayView calls this before an ordinary Say/Do Retry or Check again so the
  // reader owns the follow-state geometry capture while PlayView owns request
  // identity and replay. The reader assigns its capture callback here.
  ordinarySendCaptureRef?: { current: (() => void) | null };
  speakerStatus: SpeakerStatusProps;
  pendingCheck: PublicCheckView | null;
  canResolve: boolean;
  resolutionBusy: boolean;
  connectionMissing: boolean;
  sending: boolean;
  turnJobActive: boolean;
  actJobActive: boolean;
  resolutionJobActive: boolean;
  composerLocked: boolean;
  canSend: boolean;
  job: OpeningJobView | null;
  elapsedMs: number;
  narratorLabel: string | null;
  cancelling: boolean;
  cancelBlocked: string | null;
  pollError: MappedError | null;
  composer: ComposerDraftState;
  onComposerChange: (update: ComposerDraftState | ((prev: ComposerDraftState) => ComposerDraftState)) => void;
  onSend: () => void;
  onResolve: (kind: "roll" | "back_off", checkId: string) => void;
  onCancelJob: () => void;
  onPollRetry: () => void;
  onFillChoice: (choice: { kind: string; text: string }) => void;
  actOutcomeElement: ReactNode;
  actOutcomeEpoch: number;
  regenerateProgressElement: ReactNode;
  playChecking: boolean;
  onRefreshCampaignDetail: () => Promise<CampaignDetailResponse | null>;
  onRetryRecords: ((targetTurnId: string) => void) | null;
  /** The campaign-scoped automatic-painting root (item 2, checkpoint C3b). */
  autoPaint: AutoPaintRootValue;
  /** Soft campaign-detail refresh after an automatic painting settles: updates
   *  real Campaign/art state without reloading reader chunks, so read, scroll,
   *  and focus state survive. */
  onAutoPaintingSettled: () => Promise<unknown>;
}

function turnDomId(id: string): string {
  return `turn-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function isScrollableY(node: HTMLElement): boolean {
  const style = window.getComputedStyle(node);
  return style.overflowY === "auto" || style.overflowY === "scroll";
}

function hostAndScrollParent(node: HTMLElement | null): {
  host: HTMLElement | null;
  scroller: HTMLElement;
} {
  const root = node?.getRootNode();
  const host =
    (root && root instanceof ShadowRoot ? (root.host as HTMLElement) : null) ??
    document.querySelector<HTMLElement>("marinara-capability-tavola");
  let scroller: HTMLElement | null = null;
  let cursor = host?.parentElement ?? null;
  while (cursor && cursor !== document.body) {
    if (isScrollableY(cursor)) {
      scroller = cursor;
      break;
    }
    cursor = cursor.parentElement;
  }
  if (!scroller) {
    scroller = (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
  }
  return { host, scroller };
}

function canReceiveFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest("[inert]")) return false;
  return el.getClientRects().length > 0;
}

// The act-error failure block renders inside the dock composer. The reader may
// live in a ShadowRoot (Engine host) or the plain document, so query the root
// the scroller belongs to.
function queryActError(rootNode: Node): HTMLElement | null {
  return rootNode instanceof ShadowRoot
    ? rootNode.querySelector<HTMLElement>('[data-testid="act-error"]')
    : document.querySelector<HTMLElement>('[data-testid="act-error"]');
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1" transform="translate(1,1)" />
    </svg>
  );
}

function BrandGlyph() {
  return (
    <svg viewBox="0 0 28 32" fill="none" aria-hidden="true">
      <path d="M14 1.5 26 8.5v15L14 30.5 2 23.5v-15L14 1.5Z" stroke="currentColor" strokeWidth="1" />
      <path
        d="m14 1.5 5 12-5 17-5-17 5-12Zm-12 7 17 5 7-5M2 23.5l17-5 7 5M9 13.5l10 5"
        stroke="currentColor"
        strokeWidth=".8"
        opacity=".75"
      />
    </svg>
  );
}

export function PlayReaderView(props: PlayReaderViewProps) {
  const {
    campaignId,
    detail,
    subview,
    onSubviewChange,
    onBack,
    onAnnounce,
    historyContent,
    recordsContent,
    settingsContent,
    tavaSettingsContent,
    openCorrectionTarget = null,
    onOpenCorrectionTargetHandled,
    gmNotesOn,
    correctionLocked,
    onCorrectionCommitted,
    onRefreshHead,
    historyEpoch,
    speakerProseLabels,
    speakerConnectionId,
    liveActionReadyRef: liveActionReadyPropRef,
    ordinarySendCaptureRef,
    speakerStatus,
    pendingCheck,
    canResolve,
    connectionMissing,
    sending,
    turnJobActive,
    actJobActive,
    resolutionJobActive,
    composerLocked,
    canSend,
    job,
    elapsedMs,
    narratorLabel,
    cancelling,
    cancelBlocked,
    pollError,
    composer,
    onComposerChange,
    onSend,
    onResolve,
    onCancelJob,
    onPollRetry,
    onFillChoice,
    actOutcomeElement,
    actOutcomeEpoch,
    regenerateProgressElement,
    playChecking,
    onRefreshCampaignDetail,
    onRetryRecords,
    autoPaint,
    onAutoPaintingSettled,
  } = props;

  // Compatibility shim: map the subview to the old tab id so existing effect
  // deps and play-only guards keep working unchanged.
  const campaignTab: string =
    subview.kind === "play" ? "play" : subview.kind === "records" ? subview.section : subview.kind;
  const isPlayTab = subview.kind === "play";

  const headTurnView: TurnView | null = detail.headTurn;
  const headTurnId = detail.progress?.headTurnId ?? null;
  const activeLineId = detail.progress?.activeLineId ?? null;
  const headRequestId = detail.progress?.headRequestId ?? null;
  const campaignTitle = detail.campaign?.title ?? "Tavola";
  const playerName = detail.campaign?.playerName ?? "";

  const [chunks, setChunks] = useState<ReaderPage[]>([]);
  const [readerLoading, setReaderLoading] = useState(true);
  const [readerLoadingEarlier, setReaderLoadingEarlier] = useState(false);
  const [readerError, setReaderError] = useState<MappedError | null>(null);
  const [readerEarlierError, setReaderEarlierError] = useState<MappedError | null>(null);
  const [loadedTipTurnId, setLoadedTipTurnId] = useState<string | null>(null);
  const [readerAttempt, setReaderAttempt] = useState(0);
  const [selectedPageKey, setSelectedPageKey] = useState<string | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  // Look-turn boundary selection: the last scene/time boundary whose article
  // top has passed LOOK_BOUNDARY_RATIO of the visible viewport. Separate from activeTurnId (35% stage line, used for
  // reading-earlier detection and the rail highlight) and from read-mark
  // selection (50% scroller).
  const [lookBoundaryTurnId, setLookBoundaryTurnId] = useState<string | null>(null);
  const lookBoundaryTurnsRef = useRef<
    readonly { id: string; scene: { location: string; time: { part: string } } }[]
  >([]);
  const requestedCursorsRef = useRef<Set<string>>(new Set());
  const [isPhoneLayout, setIsPhoneLayout] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 860px)").matches,
  );
  // Touch detection is exactly '(hover: none) and (pointer: coarse)'. The four
  // focus sites and the gradual bar behave differently on touch vs desktop.
  const [isTouch, setIsTouch] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none) and (pointer: coarse)").matches,
  );
  // Phone action bar (item 4, A2): gradual open proportion p in 0..1 instead
  // of a binary open/closed. phoneBarP drives the traded heights; the state
  // machine in phoneBarStateRef decides the target from scroll and taps.
  const [phoneBarP, setPhoneBarP] = useState(0);
  const phoneBarStateRef = useRef<PhoneBarState>(initialPhoneBarState());
  const phoneBarDimsRef = useRef<{ stripH: number; fullH: number; compactH: number; ramp: number } | null>(
    null,
  );
  const phoneBarTextareaFocusedRef = useRef(false);
  // True only while the gradual phone bar actually applies (phone layout,
  // live page, action ready, no pending check, chapter not closed). Every
  // phone-bar measure/layout path gates on this ref so inline height,
  // overflow and inert never leak to desktop, earlier pages, pending checks,
  // chapter-closed state or unmount. Assigned during render below.
  const phoneBarModeActiveRef = useRef(false);
  // Scroll intent guard: distinguishes deliberate user scrolls from
  // programmatic and layout-induced scroll events.
  const scrollIntentRef = useRef<ScrollIntentState>(initialScrollIntentState());
  // Latest measureSign, so scroll/layout handlers never re-subscribe when the
  // sign inputs (including the per-second elapsedMs tick) change identity.
  const measureSignRef = useRef<() => void>(() => {});
  // Ideas lifecycle: the player closing Ideas keeps them closed until the bar
  // has fully lowered again (p reaches 0), which resets this flag.
  const ideasClosedByPlayerRef = useRef(false);
  const readerEpochRef = useRef(0);
  const retryKeepPageRef = useRef(false);
  const earlierAbortRef = useRef<AbortController | null>(null);
  const readerLoadingEarlierRef = useRef(false);
  const chunksRef = useRef<ReaderPage[]>([]);
  const previousSpeakerConnectionRef = useRef<string | null>(speakerConnectionId);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stripWriteRef = useRef<HTMLButtonElement | null>(null);
  const intentGroupRef = useRef<HTMLDivElement | null>(null);
  const ideasToggleRef = useRef<HTMLElement | null>(null);

  const [lookPrefs, setLookPrefs] = useState<LookPreferences>(() => readLookPreferences());
  const themePref = lookPrefs.theme;
  const [systemLight, setSystemLight] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
      : false,
  );
  const { reducedMotion, hostReduce, deviceReduce } = useReducedMotion(lookPrefs.motion);
  const resolvedTheme = resolveThemeMode(themePref, systemLight);
  const [isWideRail, setIsWideRail] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(min-width: 1024px)").matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const lightMq = window.matchMedia("(prefers-color-scheme: light)");
    const onLight = () => setSystemLight(lightMq.matches);
    lightMq.addEventListener?.("change", onLight);
    return () => {
      lightMq.removeEventListener?.("change", onLight);
    };
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== LOOK_PREFS_STORAGE_KEY && event.key !== THEME_STORAGE_KEY) {
        return;
      }
      setLookPrefs(readLookPreferences());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 860px)");
    const railMq = window.matchMedia("(min-width: 1024px)");
    const touchMq = window.matchMedia("(hover: none) and (pointer: coarse)");
    const update = () => {
      setIsPhoneLayout(mq.matches);
      setIsWideRail(railMq.matches);
      setIsTouch(touchMq.matches);
    };
    update();
    mq.addEventListener?.("change", update);
    railMq.addEventListener?.("change", update);
    touchMq.addEventListener?.("change", update);
    window.addEventListener("resize", update);
    return () => {
      mq.removeEventListener?.("change", update);
      railMq.removeEventListener?.("change", update);
      touchMq.removeEventListener?.("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  // Reader fetch: pinned to head Turn id without moving head. Speaker connection
  // changes refetch every already-loaded page so cached non-head labels refresh.
  useEffect(() => {
    const epoch = ++readerEpochRef.current;
    let cancelled = false;
    const controller = new AbortController();
    earlierAbortRef.current?.abort();
    earlierAbortRef.current = null;
    readerLoadingEarlierRef.current = false;
    requestedCursorsRef.current.clear();

    const speakerChanged = previousSpeakerConnectionRef.current !== speakerConnectionId;
    previousSpeakerConnectionRef.current = speakerConnectionId;
    const previousNewestTip = chunksRef.current[0]?.tipTurnId ?? null;
    const preservePages = speakerChanged && previousNewestTip !== null && previousNewestTip === headTurnId;
    const requestedPageCount = preservePages ? Math.max(1, chunksRef.current.length) : 1;

    const keepSelectedPageOnRetry = retryKeepPageRef.current;
    retryKeepPageRef.current = false;
    setReaderLoading(true);
    setReaderError(null);
    setReaderLoadingEarlier(false);
    setReaderEarlierError(null);

    const run = async (): Promise<void> => {
      try {
        const collected: ReaderPage[] = [];
        const first = await getReader(
          campaignId,
          headTurnId ? { tipTurnId: headTurnId } : {},
          controller.signal,
        );
        if (cancelled || controller.signal.aborted || epoch !== readerEpochRef.current) return;
        collected.push(first);
        const tipForPages = first.tipTurnId;
        for (let i = 1; i < requestedPageCount; i += 1) {
          const prev = collected[i - 1];
          if (!prev || prev.before === null) break;
          const params: { tipTurnId?: string; before: string } = { before: prev.before };
          if (tipForPages) params.tipTurnId = tipForPages;
          const next = await getReader(campaignId, params, controller.signal);
          if (cancelled || controller.signal.aborted || epoch !== readerEpochRef.current) return;
          if (next.tipTurnId !== tipForPages) break;
          collected.push(next);
        }
        if (cancelled || controller.signal.aborted || epoch !== readerEpochRef.current) return;
        chunksRef.current = collected;
        setChunks(collected);
        setLoadedTipTurnId(headTurnId);
        if (!preservePages && !keepSelectedPageOnRetry) setSelectedPageKey(null);
        setReaderLoading(false);
        setReaderError(null);
      } catch (error: unknown) {
        if (cancelled || controller.signal.aborted || epoch !== readerEpochRef.current) return;
        setReaderError(toMappedError(error));
        setReaderLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
      earlierAbortRef.current?.abort();
      earlierAbortRef.current = null;
      readerLoadingEarlierRef.current = false;
      readerEpochRef.current += 1;
    };
  }, [campaignId, headTurnId, headRequestId, historyEpoch, readerAttempt, speakerConnectionId]);

  useEffect(() => {
    chunksRef.current = chunks;
  }, [chunks]);

  const speakerEnabled = speakerConnectionId !== null;
  const visibleChunks = useMemo(
    () => chunksWithSpeakerLabels(chunks, speakerEnabled),
    [chunks, speakerEnabled],
  );
  const allTurns = useMemo(() => flattenReaderChunks(visibleChunks), [visibleChunks]);
  // Turn ids on the current loaded chain, for New-turn arrival marker
  // validation (a marker is honoured only while its Turn is on this chain).
  const chainTurnIdSet = useMemo(() => new Set(allTurns.map((turn) => turn.id)), [allTurns]);
  const pages = useMemo(() => buildChapterPages(visibleChunks), [visibleChunks]);
  const livePage: ReaderChapterPage | null = pages[pages.length - 1] ?? null;
  const foundPageIndex = selectedPageKey === null ? -1 : pages.findIndex((p) => p.key === selectedPageKey);
  const currentPageIndex =
    selectedPageKey === null
      ? Math.max(0, pages.length - 1)
      : foundPageIndex >= 0
        ? foundPageIndex
        : Math.max(0, pages.length - 1);
  const currentPage: ReaderChapterPage | null = pages[currentPageIndex] ?? null;
  const isLiveView = Boolean(livePage && currentPage && livePage.key === currentPage.key);
  const isEarlierPageView = showPageReturnBar(currentPage, livePage);
  const latestReaderTurn = livePage?.turns[livePage.turns.length - 1] ?? null;
  const oldestCursor = chunks[chunks.length - 1]?.before ?? null;
  const hasOlderUnloaded = oldestCursor !== null;

  // Mirror the current page's Turn scene data into a ref so measureScrollState
  // can detect scene/time boundaries without re-subscribing scroll listeners
  // on every page change.
  useEffect(() => {
    lookBoundaryTurnsRef.current = currentPage?.turns ?? [];
  }, [currentPage]);

  const liveActionReady = readerHeadTipReady({
    loadedTipTurnId,
    headTurnId,
    loadedTurnCount: allTurns.length,
    loading: readerLoading,
    errorPresent: readerError !== null,
  });

  const revealedInstantListRef = useRef<string[] | null>(null);
  if (revealedInstantListRef.current === null) {
    revealedInstantListRef.current = readInstantReveals();
  }
  const [revealedInstantIds, setRevealedInstantIds] = useState<ReadonlySet<string>>(
    () => new Set(revealedInstantListRef.current ?? []),
  );
  const [instantRollingTurnId, setInstantRollingTurnId] = useState<string | null>(null);
  const instantRollTimerRef = useRef<number | null>(null);
  const pendingInstantRevealRef = useRef<string | null>(null);

  const latestInstantHeadTurnId = latestReaderTurn?.id ?? null;
  const isHeadInstantStaged = Boolean(
    isLiveView &&
    latestReaderTurn &&
    latestReaderTurn.check !== null &&
    instantRollNeedsStaging({
      turnKind: latestReaderTurn.kind,
      hasRoll: latestReaderTurn.roll !== null,
      hasCheck: latestReaderTurn.check !== null,
      isLiveHead: true,
      revealed: latestInstantHeadTurnId !== null && revealedInstantIds.has(latestInstantHeadTurnId),
    }),
  );

  const clearInstantRollTimer = useCallback(() => {
    if (instantRollTimerRef.current !== null) {
      window.clearTimeout(instantRollTimerRef.current);
      instantRollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const list = readInstantReveals();
    revealedInstantListRef.current = list;
    setRevealedInstantIds(new Set(list));
  }, [campaignId]);

  const finishInstantReveal = useCallback((turnId: string) => {
    const next = addRevealedInstantTurnId(revealedInstantListRef.current ?? [], turnId);
    revealedInstantListRef.current = next;
    writeInstantReveals(next);
    pendingInstantRevealRef.current = turnId;
    setRevealedInstantIds(new Set(next));
    setInstantRollingTurnId((current) => (current === turnId ? null : current));
  }, []);

  const onStagedInstantRoll = useCallback(
    (turnId: string) => {
      if (
        !liveActionReady ||
        !isHeadInstantStaged ||
        latestInstantHeadTurnId !== turnId ||
        instantRollingTurnId !== null
      ) {
        return;
      }
      clearInstantRollTimer();
      if (reducedMotion) {
        finishInstantReveal(turnId);
        return;
      }
      setInstantRollingTurnId(turnId);
      instantRollTimerRef.current = window.setTimeout(() => {
        instantRollTimerRef.current = null;
        finishInstantReveal(turnId);
      }, INSTANT_STAGED_ROLL_MS);
    },
    [
      liveActionReady,
      isHeadInstantStaged,
      latestInstantHeadTurnId,
      instantRollingTurnId,
      reducedMotion,
      clearInstantRollTimer,
      finishInstantReveal,
    ],
  );

  useEffect(() => {
    setInstantRollingTurnId(null);
    return () => clearInstantRollTimer();
  }, [latestInstantHeadTurnId, campaignId, clearInstantRollTimer]);

  // Enabling reduced motion mid-roll clears the pending timer and reveals at
  // once (host setting or Look On switched during rolling). Same reveal path as
  // starting Roll under reduced motion: stored order, announcement, no server calls.
  useEffect(() => {
    if (!reducedMotion || instantRollingTurnId === null) return;
    clearInstantRollTimer();
    finishInstantReveal(instantRollingTurnId);
  }, [reducedMotion, instantRollingTurnId, clearInstantRollTimer, finishInstantReveal]);

  if (liveActionReadyPropRef) liveActionReadyPropRef.current = liveActionReady;
  useEffect(() => {
    if (liveActionReadyPropRef) liveActionReadyPropRef.current = liveActionReady;
  }, [liveActionReady, liveActionReadyPropRef]);
  useEffect(
    () => () => {
      if (liveActionReadyPropRef) liveActionReadyPropRef.current = false;
    },
    [liveActionReadyPropRef],
  );

  const loadEarlier = useCallback(async (): Promise<void> => {
    const beforeCursor = oldestCursor;
    if (beforeCursor === null || readerLoadingEarlierRef.current) return;
    if (requestedCursorsRef.current.has(beforeCursor)) return;
    requestedCursorsRef.current.add(beforeCursor);
    const epoch = readerEpochRef.current;
    const expectedTip = chunksRef.current[0]?.tipTurnId ?? headTurnId;
    readerLoadingEarlierRef.current = true;
    const controller = new AbortController();
    earlierAbortRef.current?.abort();
    earlierAbortRef.current = controller;
    setReaderLoadingEarlier(true);
    setReaderEarlierError(null);
    try {
      const params: { tipTurnId?: string; before: string } = { before: beforeCursor };
      if (expectedTip) params.tipTurnId = expectedTip;
      const page = await getReader(campaignId, params, controller.signal);
      if (controller.signal.aborted || epoch !== readerEpochRef.current) return;
      if (expectedTip !== null && page.tipTurnId !== expectedTip) {
        requestedCursorsRef.current.delete(beforeCursor);
        setReaderEarlierError(
          clientError("The earlier story page did not match the current story. Retry to load it again."),
        );
        return;
      }
      setChunks((previous) => appendEarlierChunk(previous, page, beforeCursor, expectedTip));
      setReaderEarlierError(null);
    } catch (error: unknown) {
      if (controller.signal.aborted || epoch !== readerEpochRef.current) return;
      requestedCursorsRef.current.delete(beforeCursor);
      setReaderEarlierError(toMappedError(error));
    } finally {
      if (earlierAbortRef.current === controller) earlierAbortRef.current = null;
      if (epoch === readerEpochRef.current) {
        readerLoadingEarlierRef.current = false;
        setReaderLoadingEarlier(false);
      }
    }
  }, [campaignId, oldestCursor, headTurnId]);

  // Drawers, lightbox, and focus/inert stack.
  const markedEpochRef = useRef(0);
  const markedAbortRef = useRef<AbortController | null>(null);
  const [markedLoading, setMarkedLoading] = useState(false);
  const [markedError, setMarkedError] = useState<string | null>(null);
  const archiveAbortRef = useRef<AbortController | null>(null);
  const archiveEpochRef = useRef(0);
  const archiveLoadingRef = useRef(false);
  const archiveChunksRef = useRef<ReaderPage[]>([]);
  const archiveNextCursorRef = useRef<string | null | undefined>(undefined);
  const archiveAutoStartedRef = useRef(false);
  const jumpAbortRef = useRef<AbortController | null>(null);
  const [drawerStack, setDrawerStack] = useState<DrawerEntry[]>([]);
  const currentDrawer = drawerStack[drawerStack.length - 1] ?? null;
  const drawerOpen = currentDrawer !== null;
  const [lightboxView, setLightboxView] = useState<ArtLightboxView | null>(null);
  const [paintTarget, setPaintTarget] = useState<PaintDialogTarget | null>(null);
  const [paintSession, setPaintSession] = useState(0);
  // The controller-owned review dialog view (opened only from the quiet
  // status-line action or the target Paint control; see openAutoReview).
  const [autoReviewOpen, setAutoReviewOpen] = useState(false);
  const lightboxOpen = lightboxView !== null;
  const paintOpen = paintTarget !== null;
  const lightboxShown = lightboxOpen && lookPrefs.art && !paintOpen;

  const layoutRef = useRef<HTMLDivElement | null>(null);
  const drawerNodeRef = useRef<HTMLElement | null>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);
  const hereBarRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!lookPrefs.art && lightboxView !== null) setLightboxView(null);
  }, [lookPrefs.art, lightboxView, paintTarget]);

  const inertFlags = useOverlayInert({
    drawerOpen,
    lightboxOpen: lightboxShown || paintOpen || autoReviewOpen,
    layoutRef,
    drawerRef: drawerNodeRef,
    drawerTriggerRef,
    lightboxTriggerRef,
    fallbackRef: hereBarRef,
  });

  // Runs after useOverlayInert so a modal's own focus restore always wins when
  // a drawer or lightbox closed on the same commit as an instant reveal.
  useEffect(() => {
    const targetId = pendingInstantRevealRef.current;
    if (!targetId || !revealedInstantIds.has(targetId)) return;
    pendingInstantRevealRef.current = null;

    const rootNode = layoutRef.current?.getRootNode();
    const shadowActive = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
    const shadowHost = rootNode instanceof ShadowRoot ? rootNode.host : null;
    const docActive = document.activeElement;
    const focusInsideRoot =
      shadowActive !== null && shadowActive !== shadowHost && shadowActive !== document.body;
    const focusElsewhereInDocument =
      docActive !== null &&
      docActive !== document.body &&
      docActive !== document.documentElement &&
      docActive !== shadowHost;
    // While a drawer or lightbox modal owns focus (and layout is inert), the
    // reveal still announces below but never moves focus out of the modal.
    const focusLost =
      !drawerOpen &&
      !lightboxOpen &&
      !paintOpen &&
      !autoReviewOpen &&
      !focusInsideRoot &&
      !focusElsewhereInDocument;
    if (focusLost) {
      const article = scrollRef.current?.querySelector<HTMLElement>(
        `article[data-turn-id="${CSS.escape(targetId)}"]`,
      );
      const focusTarget =
        article?.querySelector<HTMLElement>('[data-testid="roll-result"]') ??
        article?.querySelector<HTMLElement>(".roll-instant") ??
        article ??
        null;
      if (canReceiveFocus(focusTarget)) focusTarget.focus({ preventScroll: true });
    }

    const turn = allTurns.find((entry) => entry.id === targetId);
    if (!turn) return;
    const result = resultAnnouncementForTurn(turn, allTurns);
    if (result) onAnnounce(result);
  }, [revealedInstantIds, allTurns, onAnnounce, drawerOpen, lightboxOpen, paintOpen, autoReviewOpen]);

  // Keep focus inside the drawer when navigating its internal stack. A child
  // view that focused its own input on mount keeps that focus.
  const drawerDepthRef = useRef(0);
  useEffect(() => {
    if (
      drawerOpen &&
      drawerStack.length !== drawerDepthRef.current &&
      drawerDepthRef.current > 0 &&
      !lightboxOpen &&
      !paintOpen &&
      !autoReviewOpen
    ) {
      const rootNode = drawerNodeRef.current?.getRootNode();
      const active = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
      if (!active || !drawerNodeRef.current?.contains(active)) {
        const closeButton = drawerNodeRef.current?.querySelector<HTMLButtonElement>(
          '[data-testid="drawer-close"]',
        );
        closeButton?.focus({ preventScroll: true });
      }
    }
    drawerDepthRef.current = drawerStack.length;
  }, [drawerOpen, drawerStack.length, lightboxOpen, paintOpen, autoReviewOpen]);

  const openDrawer = (entry: DrawerEntry, trigger: HTMLElement | null) => {
    if (!drawerOpen) drawerTriggerRef.current = trigger;
    setDrawerStack((previous) => [...previous, entry]);
  };
  const closeDrawer = () => {
    markedEpochRef.current += 1;
    markedAbortRef.current?.abort();
    markedAbortRef.current = null;
    setMarkedLoading(false);
    jumpAbortRef.current?.abort();
    jumpAbortRef.current = null;
    setDrawerStack([]);
  };
  const popDrawer = () => {
    setDrawerStack((previous) => previous.slice(0, -1));
  };

  // Opens the correction drawer when the parent requests a target (the History
  // records-failure Correct link). The trigger is unknown here, so focus
  // returns to the fallback control when the drawer closes. The ref guard
  // keeps a re-run effect from opening the same request twice.
  const handledCorrectionTargetRef = useRef<CorrectionDrawerTarget | null>(null);
  useEffect(() => {
    if (!openCorrectionTarget) return;
    if (handledCorrectionTargetRef.current === openCorrectionTarget) return;
    handledCorrectionTargetRef.current = openCorrectionTarget;
    openDrawer({ kind: "correction", target: openCorrectionTarget }, null);
    onOpenCorrectionTargetHandled?.();
  }, [openCorrectionTarget, onOpenCorrectionTargetHandled]);

  const notesInDrawer = currentDrawer?.kind === "notes";

  useEffect(() => {
    if (!lookPrefs.playNotes && currentDrawer?.kind === "notes") setDrawerStack([]);
  }, [lookPrefs.playNotes, currentDrawer]);

  // Device-local first-time hint state ({ retiredIds, turnId, hintId }). Retire
  // persists synchronously in the event handler so no second hint appears.
  const [hintState, setHintState] = useState<HintBrowserState>(() => readHintBrowserState());
  const hintStateRef = useRef<HintBrowserState>(hintState);
  const retireHint = useCallback((id: HintId) => {
    const candidate = retireHintInState(hintStateRef.current, id);
    // writeHintBrowserState re-reads stored state and unions retiredIds before writing.
    const merged = writeHintBrowserState(candidate);
    // Retiring a dock hint shrinks the dock in the coming commit, which grows
    // the story scroller and can clamp scrollTop. Mark the layout guard before
    // the state update so that clamp classifies as layout movement, never as a
    // player gesture (real input still overrides the guard).
    scrollIntentRef.current = noteLayoutScrollGuard(scrollIntentRef.current, performance.now());
    hintStateRef.current = merged;
    setHintState(merged);
  }, []);

  // Cross-tab storage events union retirements into local state/ref immediately
  // and adopt canonical stored claims. If a stale external write erased a local
  // retirement, repair storage through the monotonic writer; converged tabs skip
  // setItem so listeners never ping-pong writes.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== HINTS_STORAGE_KEY) return;
      const external =
        event.key === HINTS_STORAGE_KEY ? parseHintBrowserState(event.newValue) : readHintBrowserState();
      const plan = planHintStorageEvent(hintStateRef.current, external);
      if (!sameHintState(plan.next, hintStateRef.current)) {
        hintStateRef.current = plan.next;
        setHintState(plan.next);
      }
      if (plan.repairStorage) {
        const persisted = writeHintBrowserState(plan.next);
        hintStateRef.current = persisted;
        setHintState(persisted);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Refs for scroll/slim bar/check placement.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const waitingBlockRef = useRef<HTMLDivElement | null>(null);
  // Reading-position return for subview navigation. Entering History, Records
  // or Campaign settings from the story unmounts the play-stage scroller, so
  // the scroll offset and the focused story control are captured first and
  // restored when Back to the story re-mounts it. Records inner-section
  // changes never re-capture: only a play -> subview transition captures.
  // The restore runs in the scroller's ref callback, which fires at commit
  // time before paint and before passive effects, so no read-mark or scroll
  // measurement ever observes the re-mounted scroller at offset 0.
  // The focus locator captures the Turn id plus the control key, not only the
  // data-testid: repeated controls such as turn-notes-link render on every
  // earlier Turn, so the restore must scope its query to the exact article.
  const subviewReturnRef = useRef<{
    scrollTop: number;
    focusLocator: StoryFocusLocator;
  } | null>(null);
  // The last story control that held focus. Opening the Menu moves focus into
  // the drawer before the subview change runs, so the capture falls back to
  // this remembered control instead of losing the player's place.
  const storyFocusLocatorRef = useRef<StoryFocusLocator>({ turnId: null, testId: null });

  // The Turn id of the article that contains an element, or null when the
  // element sits outside any Turn article (for example the composer).
  const turnIdForElement = (element: HTMLElement, scroller: HTMLElement): string | null => {
    const article = element.closest("article[data-turn-id]");
    if (article === null || !scroller.contains(article)) return null;
    return article.getAttribute("data-turn-id");
  };

  const handleSubviewChange = (next: PlaySubview) => {
    if (subview.kind === "play" && next.kind !== "play") {
      const scroller = scrollRef.current;
      const rootNode = layoutRef.current?.getRootNode();
      const active = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
      const focusInsideStory =
        active instanceof HTMLElement && scroller !== null && scroller.contains(active);
      const activeLocator =
        focusInsideStory && active instanceof HTMLElement && scroller !== null
          ? storyFocusLocator(turnIdForElement(active, scroller), active.getAttribute("data-testid"))
          : storyFocusLocatorRef.current;
      subviewReturnRef.current = {
        scrollTop: scroller?.scrollTop ?? 0,
        focusLocator: activeLocator.testId !== null ? activeLocator : storyFocusLocatorRef.current,
      };
    }
    onSubviewChange(next);
  };

  const attachScrollerRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    const captured = subviewReturnRef.current;
    if (node === null || !captured) return;
    subviewReturnRef.current = null;
    node.scrollTop = captured.scrollTop;
    const resolution = storyFocusResolution(captured.focusLocator);
    let focusTarget: HTMLElement | null = null;
    if (resolution.kind === "article") {
      // Scoped locator: resolve ONLY inside the captured Turn article. When
      // the article or the original control is gone, the scroller itself
      // takes focus — a whole-scroller query could focus another Turn's
      // repeated control (for example turn-notes-link on an earlier Turn).
      const article = node.querySelector<HTMLElement>(
        `article[data-turn-id="${CSS.escape(resolution.turnId)}"]`,
      );
      focusTarget =
        article?.querySelector<HTMLElement>(`[data-testid="${CSS.escape(resolution.testId)}"]`) ?? null;
    } else if (resolution.kind === "scroller-query") {
      // Unscoped locator captured outside any Turn article (for example the
      // composer): a whole-scroller query is safe because the control is not
      // repeated across Turns.
      focusTarget = node.querySelector<HTMLElement>(`[data-testid="${CSS.escape(resolution.testId)}"]`);
    }
    (focusTarget ?? node).focus({ preventScroll: true });
  }, []);
  // The dock's traded regions, attached once so the phone-bar measure/layout
  // paths read refs instead of re-querying the dock every pass.
  const composerRegionRef = useRef<HTMLElement | null>(null);
  const dockStripRef = useRef<HTMLDivElement | null>(null);
  // Send following: one ordinary Say/Do send (composer send, ordinary Retry,
  // ordinary Check again) captures whether the reader was at the story end;
  // the commit frames the new Turn only while that follow still holds. The
  // pure transitions in pure.ts own every change to this state.
  const sendFollowRef = useRef<SendFollowState>(initialSendFollowState());
  // Clears the send-follow state where a send's state is fully superseded
  // (arrival commit, failure outcome, resolution request, non-act job).
  const clearSendFollowState = useCallback(() => {
    sendFollowRef.current = initialSendFollowState();
  }, []);
  // Look-turn changes apply instantly during this window (initial load and
  // jumps); otherwise they settle for LOOK_TURN_SETTLE_MS.
  const lookInstantUntilRef = useRef<number>(Date.now() + LOOK_INSTANT_WINDOW_MS);
  const checkPanelRef = useRef<HTMLElement | null>(null);
  const checkRollButtonRef = useRef<HTMLButtonElement | null>(null);
  const [slimState, setSlimState] = useState({ visible: false, compact: false, quiet: false });
  const [shellHeight, setShellHeight] = useState<number | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const stickBottomRef = useRef(true);

  // Monotonic device-local read state for this campaign and durable line.
  // Story so far, Find, and Welcome back all read from this one state.
  const lineKey = lineKeyForLineId(activeLineId);
  const [readMark, setReadMark] = useState<ReadLineMark | null>(() =>
    readLineReadMark(campaignId, activeLineId),
  );
  const readMarkRef = useRef<ReadLineMark | null>(readMark);
  const arrivalReadMarkRef = useRef<ReadLineMark | null>(readMark);
  const lastReadLineKeyRef = useRef<string>(lineKey);
  const [readingTurnId, setReadingTurnId] = useState<string | null>(null);

  useEffect(() => {
    if (lastReadLineKeyRef.current === lineKey) return;
    lastReadLineKeyRef.current = lineKey;
    const next = readLineReadMark(campaignId, activeLineId);
    readMarkRef.current = next;
    setReadMark(next);
    returnOpenRef.current = false;
    setReturnCardOpen(false);
    setReturnModel(null);
  }, [campaignId, activeLineId, lineKey]);

  const measureReadMarks = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || allTurns.length === 0) return;
    const sr = scroller.getBoundingClientRect();
    if (sr.height <= 0) return;
    const lineY = sr.top + sr.height * READING_LINE_RATIO;
    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const articles = Array.from(scroller.querySelectorAll<HTMLElement>("article[data-turn-id]"));
    const turnIds: string[] = [];
    const bottoms: number[] = [];
    let readingCandidate: string | null = null;
    let lastId: string | null = null;
    for (const article of articles) {
      const id = article.getAttribute("data-turn-id");
      if (!id) continue;
      lastId = id;
      const rect = article.getBoundingClientRect();
      if (isHeadInstantStaged && id === latestInstantHeadTurnId) continue;
      turnIds.push(id);
      bottoms.push(rect.bottom - sr.top);
      if (rect.top <= lineY) readingCandidate = id;
    }
    if (distFromBottom < READ_AT_BOTTOM_PX && lastId !== null) {
      readingCandidate = lastId;
    } else if (readingCandidate === null) {
      const lastMeasured = turnIds[turnIds.length - 1];
      if (lastMeasured !== undefined) readingCandidate = lastMeasured;
    }
    if (readingCandidate !== null) {
      const candidate = readingCandidate;
      setReadingTurnId((previous) => (previous === candidate ? previous : candidate));
    }
    const readIdsNow = computeReadTurnIds({
      turnIds,
      bottoms,
      scrollerHeight: sr.height,
      distFromBottom,
      bottomThresholdPx: READ_AT_BOTTOM_PX,
      readingLineRatio: READING_LINE_RATIO,
    });
    const next = advanceReadMark(readMarkRef.current, allTurns, readIdsNow, Date.now());
    // writeLineReadMark merges with fresh storage and writes only when storage
    // differs, so converging storage after an external stale write costs no
    // extra localStorage write once converged.
    const persisted = writeLineReadMark(campaignId, activeLineId, next, allTurns);
    const effective = persisted ?? next;
    if (!sameReadLineMark(effective, readMarkRef.current)) {
      readMarkRef.current = effective;
      setReadMark(effective);
    }
  }, [activeLineId, allTurns, campaignId, isHeadInstantStaged, latestInstantHeadTurnId]);

  // Cross-tab read state sync: merge external storage writes into this tab's
  // in-memory mark monotonically so Story so far, Find, and Welcome back never
  // regress or overwrite another tab's newer read state.
  useEffect(() => {
    const key = readStateStorageKey(campaignId);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      const stored = readLineReadMark(campaignId, activeLineId);
      const merged = mergeReadLineMarks(allTurns, readMarkRef.current, stored);
      if (!sameReadLineMark(merged, readMarkRef.current)) {
        readMarkRef.current = merged;
        setReadMark(merged);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [activeLineId, allTurns, campaignId]);

  // Inline Welcome back card state. The model is pinned per open so scrolling
  // or later read marks never rewrite a card that is already on screen.
  const [returnModel, setReturnModel] = useState<WelcomeBackModel | null>(null);
  const [returnCardOpen, setReturnCardOpen] = useState(false);
  const returnOpenRef = useRef(false);
  const returnAutoEvalRef = useRef(false);
  const returnFramedModelRef = useRef<WelcomeBackModel | null>(null);
  const returnCardRef = useRef<HTMLElement | null>(null);
  const returnPrimaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const returnScrollCompRef = useRef<{
    scroller: HTMLElement;
    nextEl: Element;
    beforeTop: number;
  } | null>(null);

  const setReturnOpen = useCallback((open: boolean) => {
    returnOpenRef.current = open;
    setReturnCardOpen(open);
  }, []);

  const measureViewportHeight = useCallback(() => {
    if (campaignTab !== "play") return;
    const { host, scroller } = hostAndScrollParent(layoutRef.current);
    const vv = window.visualViewport;
    const viewTop = Math.max(0, vv ? vv.offsetTop : 0);
    const viewBottom = Math.min(window.innerHeight, vv ? vv.offsetTop + vv.height : window.innerHeight);
    const spRect = scroller.getBoundingClientRect();
    const innerTop = spRect.top + scroller.clientTop;
    const innerBottom = innerTop + scroller.clientHeight;
    const visibleTop = Math.max(viewTop, innerTop);
    const visibleBottom = Math.min(viewBottom, innerBottom);

    if (host && visibleBottom > visibleTop) {
      const hostTopNow = host.getBoundingClientRect().top;
      const delta = hostTopNow - visibleTop;
      if (Math.abs(delta) > 1) {
        const nextScrollTop = Math.max(0, Math.round(scroller.scrollTop + delta));
        if (nextScrollTop !== scroller.scrollTop) {
          scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
          scroller.scrollTop = nextScrollTop;
        }
      }
    }
    const hostTop = host ? host.getBoundingClientRect().top : visibleTop;
    const top = Math.min(Math.max(hostTop, visibleTop), visibleBottom);
    const height = Math.max(240, Math.round(visibleBottom - top));
    setShellHeight((previous) => (previous === height ? previous : height));
  }, [campaignTab]);

  useEffect(() => {
    if (campaignTab !== "play") return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measureViewportHeight();
      });
    };
    measureViewportHeight();
    const { scroller } = hostAndScrollParent(layoutRef.current);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("focusin", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(scroller);
    if (layoutRef.current) observer?.observe(layoutRef.current);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("focusin", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [measureViewportHeight, campaignTab, isPhoneLayout]);

  const measureScrollState = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const sr = scroller.getBoundingClientRect();
    if (sr.height <= 0) return;

    const articles = Array.from(scroller.querySelectorAll<HTMLElement>("article[data-turn-id]"));
    if (articles.length > 0) {
      // The reading line is measured against the stage (story area plus bar),
      // so the bar growing cannot move the reading-line Turn.
      const stageRect = stageWrapRef.current?.getBoundingClientRect() ?? sr;
      const lineY = stageRect.top + stageRect.height * STAGE_READING_LINE_RATIO;
      let chosen = articles[0] ?? null;
      for (const article of articles) {
        if (article.getBoundingClientRect().top <= lineY) chosen = article;
        else break;
      }
      const nextId = chosen?.getAttribute("data-turn-id") ?? null;
      setActiveTurnId((previous) => (previous === nextId ? previous : nextId));

      // Look-turn boundary selection: the last scene/time boundary whose
      // rendered anchor has passed LOOK_BOUNDARY_RATIO of the VISIBLE
      // viewport. The anchor is the scene heading top when a heading exists
      // (location change), else the article top (time-only change). The
      // visible area is the scroller's client rect clipped to the visual
      // viewport, so the masthead and host chrome never shift the line.
      const turns = lookBoundaryTurnsRef.current;
      if (turns.length > 0) {
        const boundaryIndexes = new Set(lookBoundaryIndexes(turns));
        const vv = window.visualViewport;
        const viewTop = Math.max(0, vv ? vv.offsetTop : 0);
        const viewBottom = Math.min(window.innerHeight, vv ? vv.offsetTop + vv.height : window.innerHeight);
        const innerTop = sr.top + scroller.clientTop;
        const innerBottom = innerTop + scroller.clientHeight;
        const visibleTop = Math.max(viewTop, innerTop);
        const visibleBottom = Math.min(viewBottom, innerBottom);
        const visibleHeight = visibleBottom - visibleTop;
        if (visibleHeight > 0) {
          const boundaries: { turnId: string; top: number }[] = [];
          for (let i = 0; i < articles.length && i < turns.length; i += 1) {
            if (!boundaryIndexes.has(i)) continue;
            const article = articles[i];
            const turn = turns[i];
            if (!article || !turn) continue;
            // The scene heading renders as a sibling BEFORE the article, so
            // on a location change it crosses the line before the article
            // top does. Use the heading top when present; time-only
            // boundaries (no heading) use the article top.
            const heading = scroller.querySelector<HTMLElement>(
              `.scene-head[data-turn-id="${CSS.escape(turn.id)}"]`,
            );
            const anchor = heading ?? article;
            boundaries.push({
              turnId: turn.id,
              top: anchor.getBoundingClientRect().top,
            });
          }
          const nextLookId = selectLookBoundaryTurnId({
            boundaries,
            visibleTop,
            visibleHeight,
            ratio: LOOK_BOUNDARY_RATIO,
          });
          setLookBoundaryTurnId((previous) => (previous === nextLookId ? previous : nextLookId));
        }
      }
    }

    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    stickBottomRef.current = distFromBottom < READ_AT_BOTTOM_PX;
    const away = distFromBottom > READ_AT_BOTTOM_PX;
    setAwayFromBottom((previous) => (previous === away ? previous : away));

    if (!pendingCheck || !isLiveView || !liveActionReady || campaignTab !== "play") {
      setSlimState((previous) =>
        previous.visible || previous.quiet ? { visible: false, compact: false, quiet: false } : previous,
      );
      return;
    }
    const cb = checkPanelRef.current;
    const dockTop = dockRef.current?.getBoundingClientRect().top ?? sr.bottom;
    const limitBottom = Math.min(sr.bottom, dockTop);
    const r = cb?.getBoundingClientRect() ?? null;
    const visiblePx = r ? Math.min(r.bottom, limitBottom) - Math.max(r.top, sr.top) : 0;
    const btnVisibleInScroller = (el: Element | null | undefined) => {
      if (!el) return false;
      const br = el.getBoundingClientRect();
      return br.height > 0 && br.top >= sr.top - 0.5 && br.bottom <= limitBottom + 0.5;
    };
    const rollBtn = checkRollButtonRef.current ?? cb?.querySelector('[data-testid="check-roll"]') ?? null;
    const backOffBtn = pendingCheckBackOffAllowed(pendingCheck)
      ? (cb?.querySelector('[data-testid="check-back-off"]') ?? null)
      : null;
    const inlineButtonsVisible =
      !resolutionJobActive &&
      btnVisibleInScroller(rollBtn) &&
      (pendingCheckBackOffAllowed(pendingCheck) ? btnVisibleInScroller(backOffBtn) : true);
    const visible = !resolutionJobActive && r !== null && !inlineButtonsVisible;
    const compact =
      r !== null && limitBottom > sr.top && visiblePx >= Math.min(r.height, limitBottom - sr.top) * 0.55;
    const quiet = r !== null && visiblePx >= Math.min(r.height, sr.height) * 0.3;
    setSlimState((previous) =>
      previous.visible === visible && previous.compact === compact && previous.quiet === quiet
        ? previous
        : { visible, compact, quiet },
    );
  }, [campaignTab, isLiveView, liveActionReady, pendingCheck, resolutionJobActive]);

  // -------------------------------------------------------------------------
  // Phone action bar (item 4, A2): gradual open proportion p in 0..1.
  //
  // p depends only on where the story's end sits relative to the top of the
  // COMPACT bar. Raising the bar shrinks the story area from the bottom but
  // does not move the text or change that relative position, so the bar
  // cannot feed back into itself and flap. Scroll-driven changes have no
  // transition; taps, Hide and send animate for PHONE_BAR_ANIMATE_MS.
  // -------------------------------------------------------------------------

  // Measures the strip and full content heights and the resulting ramp.
  // Includes the dock-inner padding, hint-slot height and the current (possibly
  // Ideas-expanded) composer height so the compact reference is honest.
  // Gated on the actual active mode so measurement never runs for desktop,
  // earlier pages, pending checks or chapter-closed state.
  const measurePhoneBar = useCallback(() => {
    if (!phoneBarModeActiveRef.current) return;
    const dock = dockRef.current;
    if (!dock) return;
    const innerEl = dock.querySelector<HTMLElement>(".dock-inner");
    const stripEl = dockStripRef.current;
    const fullEl = composerRegionRef.current;
    const footEl = dock.querySelector<HTMLElement>(".dock-foot");
    const hintEl = dock.querySelector<HTMLElement>(".hint-slot");
    const innerCs = innerEl ? window.getComputedStyle(innerEl) : null;
    const innerPad = innerCs ? parseFloat(innerCs.paddingTop) + parseFloat(innerCs.paddingBottom) : 0;
    // Measure the natural content heights with any inline traded height
    // removed from BOTH regions, so an Ideas-open composer measures its real
    // content and the strip measures its natural height rather than the
    // traded inline height a previous layout left behind (at p=1 the strip's
    // inline height is 0, and reading offsetHeight then would pin stripH to 0
    // for every later layout).
    const prevFullHeight = fullEl?.style.height ?? "";
    const prevStripHeight = stripEl?.style.height ?? "";
    if (fullEl) fullEl.style.height = "";
    if (stripEl) stripEl.style.height = "";
    const stripH = stripEl?.offsetHeight ?? 0;
    const fullH = fullEl?.scrollHeight ?? 0;
    if (fullEl) fullEl.style.height = prevFullHeight;
    if (stripEl) stripEl.style.height = prevStripHeight;
    const footH = footEl?.offsetHeight ?? 0;
    const hintH = hintEl?.offsetHeight ?? 0;
    const compactH = stripH + footH + hintH + innerPad;
    const growth = Math.max(0, fullH - stripH);
    phoneBarDimsRef.current = {
      stripH,
      fullH,
      compactH,
      ramp: phoneBarRampPx(growth),
    };
  }, []);

  // Computes scroll-driven p from where the story end sits relative to the
  // compact bar top. The compact bar top is a fixed reference: raising the
  // bar does not change it, so p cannot flap. The story end is measured from
  // the actual current content — the bottom of the last rendered block in
  // the stream — so the stream's real bottom padding and trailing margins
  // (not a hardcoded constant) set the reference.
  const phoneBarScrollProgressNow = useCallback((): number => {
    const dims = phoneBarDimsRef.current;
    const scroller = scrollRef.current;
    const stage = stageWrapRef.current;
    if (!dims || !scroller || !stage) return 0;
    const stageRect = stage.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    // Story end Y in viewport coordinates: the border-box bottom of the last
    // rendered block in the stream. Falls back to the content bottom minus
    // the stream's measured bottom padding when no block is present.
    const streamEl = scroller.querySelector<HTMLElement>(".stream");
    const lastBlock = streamEl?.lastElementChild ?? null;
    let endY: number;
    if (lastBlock instanceof HTMLElement) {
      endY = lastBlock.getBoundingClientRect().bottom;
    } else {
      const streamCs = streamEl ? window.getComputedStyle(streamEl) : null;
      const padBottom = streamCs ? parseFloat(streamCs.paddingBottom) || 0 : 0;
      endY = scrollerRect.top + (scroller.scrollHeight - scroller.scrollTop) - padBottom;
    }
    // Compact bar top: where the dock top would be at p=0.
    const compactTop = stageRect.bottom - dims.compactH;
    const x = endY - compactTop;
    return phoneBarScrollProgress({ storyEndBelowCompactTopPx: x, rampPx: dims.ramp });
  }, []);

  // Reduces a DELIBERATE user scroll event into the phone bar state machine.
  // Called only from the scroller's scroll handler after the scroll intent
  // guard has classified the event as deliberate — never from layout, resize,
  // focus, tap or programmatic scroll changes, so layout/keyboard/
  // visual-viewport movements are never mistaken for intentional upward
  // scroll. Gated on the actual active mode.
  const handlePhoneBarScroll = useCallback(
    (measuredProgress?: number) => {
      if (!phoneBarModeActiveRef.current) return;
      const dims = phoneBarDimsRef.current;
      const scroller = scrollRef.current;
      if (!dims || !scroller) return;
      const scrollProgress = measuredProgress ?? phoneBarScrollProgressNow();
      phoneBarStateRef.current = phoneBarReduce({
        state: phoneBarStateRef.current,
        event: {
          kind: "scroll",
          scrollTop: scroller.scrollTop,
          scrollProgress,
        },
      });
    },
    [phoneBarScrollProgressNow],
  );

  // Applies the current target p to the traded heights. This NEVER reduces
  // events — it only reads the current state and writes DOM. Scroll-driven
  // calls pass animate=false; taps, Hide and send pass animate=true.
  const layoutPhoneBar = useCallback(
    (animate: boolean, measuredProgress?: number) => {
      if (!phoneBarModeActiveRef.current) return;
      const dims = phoneBarDimsRef.current;
      const dock = dockRef.current;
      if (!dims || !dock) return;
      const scrollProgress = measuredProgress ?? phoneBarScrollProgressNow();
      const busy = actJobActive && pendingCheck === null;
      const textareaFocused = phoneBarTextareaFocusedRef.current;

      const target = phoneBarTargetP({
        state: phoneBarStateRef.current,
        busy,
        textareaFocused,
        scrollProgress,
      });

      const fullEl = composerRegionRef.current;
      const stripEl = dockStripRef.current;
      const applyDom = () => {
        if (fullEl) {
          fullEl.style.height = `${(target * dims.fullH).toFixed(1)}px`;
          fullEl.style.overflow = "hidden";
        }
        if (stripEl) {
          stripEl.style.height = `${((1 - target) * dims.stripH).toFixed(1)}px`;
          stripEl.style.overflow = "hidden";
          stripEl.style.opacity = String(1 - target);
        }
        const inert = phoneBarInertState(target);
        if (fullEl) fullEl.inert = inert.openInert;
        if (stripEl) stripEl.inert = inert.stripInert;
        dock.dataset.p = target.toFixed(3);
        // Reset the player-closed Ideas flag when the bar fully lowers, so the
        // next opening shows Ideas again unless Look-hides them.
        if (target <= 0) ideasClosedByPlayerRef.current = false;
        dock.classList.toggle("phone-bar-anim", animate && !reducedMotion);
      };

      if (animate && !reducedMotion) {
        dock.classList.add("phone-bar-anim");
        applyDom();
        window.setTimeout(() => dock.classList.remove("phone-bar-anim"), PHONE_BAR_ANIMATE_MS + 20);
      } else {
        dock.classList.remove("phone-bar-anim");
        applyDom();
      }
      setPhoneBarP((prev) => (Math.abs(prev - target) < 0.001 ? prev : target));
    },
    [actJobActive, pendingCheck, reducedMotion, phoneBarScrollProgressNow],
  );

  // Removes every inline style the phone bar set, restoring desktop, earlier-
  // page and check-pending layout and interactivity. Called whenever phone-bar
  // mode does not apply (not phone layout, earlier page, chapter-closed,
  // check-pending) and on unmount.
  const clearPhoneBarInlineStyles = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const fullEl = composerRegionRef.current;
    const stripEl = dockStripRef.current;
    if (fullEl) {
      fullEl.style.height = "";
      fullEl.style.overflow = "";
      fullEl.inert = false;
    }
    if (stripEl) {
      stripEl.style.height = "";
      stripEl.style.overflow = "";
      stripEl.style.opacity = "";
      stripEl.inert = false;
    }
    delete dock.dataset.p;
    dock.classList.remove("phone-bar-anim");
  }, []);

  // Re-measure and re-layout the phone bar (for hint show/hide, Ideas toggle,
  // resize, visual-viewport changes, etc.). Gated on the actual active mode.
  const remeasurePhoneBar = useCallback(
    (animate: boolean) => {
      if (!phoneBarModeActiveRef.current) return;
      measurePhoneBar();
      layoutPhoneBar(animate);
    },
    [measurePhoneBar, layoutPhoneBar],
  );

  // Visual viewport changes (software keyboard opening/closing) alter the
  // available height; re-measure the phone bar so story and Send stay
  // reachable. This is a layout change, never a scroll event: it guards the
  // scroll intent so any clamping it causes is not read as a user gesture.
  useEffect(() => {
    if (!isPhoneLayout) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      scrollIntentRef.current = noteLayoutScrollGuard(scrollIntentRef.current, performance.now());
      remeasurePhoneBar(false);
    };
    vv.addEventListener("resize", onResize);
    vv.addEventListener("scroll", onResize);
    return () => {
      vv.removeEventListener("resize", onResize);
      vv.removeEventListener("scroll", onResize);
    };
  }, [isPhoneLayout, remeasurePhoneBar]);

  // Textarea focus pins the bar open (the keyboard is open, so the bar must
  // not lower); blur releases the pin. The layout calls are gated on the
  // actual active mode inside layoutPhoneBar.
  const handleComposerFocus = useCallback(() => {
    phoneBarTextareaFocusedRef.current = true;
    layoutPhoneBar(true);
  }, [layoutPhoneBar]);

  const handleComposerBlur = useCallback(() => {
    phoneBarTextareaFocusedRef.current = false;
    // Defer so a tap on another dock control is not misread as a blur-release.
    window.setTimeout(() => {
      if (!phoneBarTextareaFocusedRef.current) layoutPhoneBar(true);
    }, 0);
  }, [layoutPhoneBar]);

  // Pins the phone bar open (strip-tap event). Callers handle Ideas opening
  // separately (they have setIdeasOpen in scope); the post-commit re-measure
  // effect re-measures once any Ideas change has rendered.
  const pinPhoneBarOpen = useCallback(() => {
    const scroller = scrollRef.current;
    const scrollTop = scroller?.scrollTop ?? 0;
    phoneBarStateRef.current = phoneBarReduce({
      state: phoneBarStateRef.current,
      event: { kind: "strip-tap", scrollTop },
    });
    remeasurePhoneBar(true);
  }, [remeasurePhoneBar]);

  // -------------------------------------------------------------------------
  // The sign (item 5): a quiet pill at the bottom edge of the visible story,
  // above the fade, on the live page only. It replaces the dock-foot
  // latest-turn button on live pages. One timer home: the waiting block when
  // visible, the sign when it is not, never both, none on the strip.
  // -------------------------------------------------------------------------

  // A Turn that arrived while the reader was away (rereading), cleared when
  // its first line comes into view. One source of "New turn"; the other is
  // derived from current read state plus target visibility in measureSign,
  // so the sign survives leaving/reopening Tavola and an Engine remount.
  const unreadArrivedTurnIdRef = useRef<string | null>(null);
  // Turn ids this mount recorded as the player's own Send arrivals (composer
  // Say/Do, Retry, Check again). New turn never shows for them, from either
  // source and regardless of overlays; Latest turn may while the reader is
  // below. Keyed by durable Turn id, so campaign and line changes need no
  // clearing (unlike the chain-scoped marker above).
  const ownSendArrivalIdsRef = useRef<Set<string>>(new Set());
  // Turn ids whose arrival marker was already cleared this mount (their first
  // line came into view). Monotonic: the derived source never re-raises New
  // turn for a cleared Turn on a later scroll back.
  const clearedNewTurnIdsRef = useRef<Set<string>>(new Set());
  const [signView, setSignView] = useState<SignModel | null>(null);
  // The arrived Turn's first line counts as visible only above the bottom
  // fade, matching the sign tap destination (first line at the scroller top).
  const SIGN_FIRST_LINE_MARGIN_PX = 40;

  // Read flags for the loaded chain and whether the latest reader Turn has
  // been read. The sign derives new-turn eligibility from this read state
  // plus target visibility, so it works after a remount where the in-memory
  // arrival marker is gone.
  const chainReadFlags = useMemo(() => readTurnFlagsForChain(allTurns, readMark), [allTurns, readMark]);
  const latestTurnRead = useMemo(() => {
    if (!latestReaderTurn) return true;
    const index = allTurns.findIndex((turn) => turn.id === latestReaderTurn.id);
    return index >= 0 ? chainReadFlags[index] === true : true;
  }, [allTurns, chainReadFlags, latestReaderTurn]);
  // Reading earlier Turns: the active article is not the latest Turn. Shared
  // by the sign model and the hint context so both derive it identically.
  const readingEarlierTurns = useMemo(
    () => Boolean(activeTurnId !== null && latestReaderTurn !== null && activeTurnId !== latestReaderTurn.id),
    [activeTurnId, latestReaderTurn],
  );

  // Measures whether the waiting block and failure block are visible to the
  // player, and computes the sign model. The waiting block lives in the story
  // scroller; the failure block (act-error) lives in the dock composer, so its
  // visibility is measured against the composer region, not the scroller.
  // "failed" is derived from DOM presence of act-error, never from a stale
  // flag, so a visible desktop dock failure never raises a sign.
  const measureSign = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || !isLiveView || campaignTab !== "play") {
      setSignView(null);
      return;
    }
    const sr = scroller.getBoundingClientRect();
    const inScrollerView = (el: HTMLElement | null, margin = 0): boolean => {
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      return r.top < sr.bottom - margin && r.bottom > sr.top + margin && r.height > 0;
    };
    // One first-line-visibility predicate for both sign targets: the Turn
    // article's first line sits inside the scroller view above the bottom
    // fade. Any-part intersection of a long article must not count.
    const firstLineVisible = (turnId: string): boolean => {
      const el = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= sr.top - 1 && r.top < sr.bottom - SIGN_FIRST_LINE_MARGIN_PX;
    };

    // Clear unread-arrived when its Turn's FIRST LINE is in view — the same
    // destination the sign tap scrolls to (block: "start"). Any-part
    // intersection of a long article must not clear the marker. Clearing is
    // monotonic: the Turn is remembered so the derived source below never
    // re-raises New turn for it on a later scroll back.
    if (unreadArrivedTurnIdRef.current && firstLineVisible(unreadArrivedTurnIdRef.current)) {
      clearedNewTurnIdsRef.current.add(unreadArrivedTurnIdRef.current);
      unreadArrivedTurnIdRef.current = null;
    }

    // New-turn eligibility also derives from current read state plus target
    // first-line visibility, not only the in-memory arrival marker, so the
    // sign still offers "New turn ↓" after leaving and reopening Tavola and
    // after an Engine restart/remount where the marker is gone. A visible
    // target needs no sign; an unread latest Turn while rereading must offer
    // New turn. Within one mount BOTH sources exclude Turns the player just
    // sent themselves (own sends never record the marker either), and the
    // derived source excludes Turns whose arrival marker was already cleared,
    // because read state lags first-line visibility by design (a Turn counts
    // read only when its bottom passes the reading line), so scrolling
    // through an own just-sent Turn would otherwise flip Latest to New turn.
    // The derived source keeps its plain read-state-plus-visibility rule
    // otherwise: after a remount (no marker, nothing cleared) an unread
    // latest Turn whose first line is out of view still offers New turn.
    let latestFirstLineVisible = true;
    if (latestReaderTurn) {
      latestFirstLineVisible = firstLineVisible(latestReaderTurn.id);
    }
    const derivedUnreadArrival = unreadArrivalSignEligible({
      hasArrivalMarker: unreadArrivedTurnIdRef.current !== null,
      hasLatestTurn: latestReaderTurn !== null,
      latestTurnRead,
      latestFirstLineVisible,
      latestOwnSend: latestReaderTurn ? ownSendArrivalIdsRef.current.has(latestReaderTurn.id) : false,
      latestCleared: latestReaderTurn ? clearedNewTurnIdsRef.current.has(latestReaderTurn.id) : false,
    });

    // Failure block: act-error renders inside the dock composer. It exists
    // when there is an active failure; it is visible only when the composer
    // region itself has visible height AND the block intersects that region.
    // On desktop the composer is always fully visible, so a dock failure never
    // raises a sign there.
    const composerEl = composerRegionRef.current;
    const failureEl = queryActError(scroller.getRootNode());
    const hasFailure = failureEl !== null;
    let failureBlockVisible = false;
    if (failureEl && composerEl) {
      const fr = failureEl.getBoundingClientRect();
      const cr = composerEl.getBoundingClientRect();
      failureBlockVisible = fr.height > 0 && cr.height > 0 && fr.top < cr.bottom && fr.bottom > cr.top;
    }

    const waitingEl = waitingBlockRef.current;
    const waitingBlockVisible = inScrollerView(waitingEl, 20);
    const writing = actJobActive && pendingCheck === null;
    // One timer home, computed truthfully: none when nothing is writing, the
    // block when it is visible, the sign when it is not. The sign carries the
    // elapsed text only when it is the timer home.
    const timerHome = signTimerHome({ writing, waitingBlockVisible });

    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

    const model = signModel({
      isLiveView,
      overlayOpen: drawerOpen || lightboxOpen || paintOpen || autoReviewOpen || returnCardOpen,
      pendingCheckVisible: pendingCheck !== null,
      welcomeBackOpen: returnCardOpen,
      writing: timerHome !== "none",
      waitingBlockVisible,
      elapsedText: timerHome === "sign" ? formatElapsedTime(elapsedMs) : "",
      failed: hasFailure,
      failureBlockVisible,
      hasArrivedUnread: derivedUnreadArrival,
      readingEarlierTurns,
      distFromBottom,
    });
    setSignView((prev) => {
      if (prev === null && model === null) return prev;
      if (prev !== null && model !== null && prev.kind === model.kind && prev.label === model.label) {
        return prev;
      }
      return model;
    });
  }, [
    isLiveView,
    campaignTab,
    actJobActive,
    pendingCheck,
    readingEarlierTurns,
    latestReaderTurn,
    latestTurnRead,
    drawerOpen,
    lightboxOpen,
    paintOpen,
    autoReviewOpen,
    returnCardOpen,
    elapsedMs,
  ]);
  // Handlers always call the latest measureSign through this ref, so the
  // scroll/layout subscriptions never tear down and reattach when the sign
  // inputs (including the per-second elapsedMs tick) change its identity.
  measureSignRef.current = measureSign;

  // The New-turn arrival marker belongs to one campaign and durable line and
  // is honoured only while its Turn is on the current loaded chain. Campaign
  // and line changes clear it, and a marker whose Turn left the chain (line
  // switch, diverged head move) is ignored, so sign eligibility and
  // activation fall back to the actual current latest Turn — no permanent
  // dead sign after a line switch. Runs before the state-driven sign
  // measurement below so a cleared marker never paints a stale sign.
  const markerScopeRef = useRef({ campaignId, lineKey });
  useEffect(() => {
    const scope = markerScopeRef.current;
    const scopeChanged = scope.campaignId !== campaignId || scope.lineKey !== lineKey;
    markerScopeRef.current = { campaignId, lineKey };
    const next = reconcileUnreadArrivedMarker({
      markerTurnId: unreadArrivedTurnIdRef.current,
      scopeChanged,
      chainTurnIds: chainTurnIdSet,
    });
    if (next !== unreadArrivedTurnIdRef.current) {
      unreadArrivedTurnIdRef.current = next;
      measureSignRef.current();
    }
  }, [campaignId, lineKey, chainTurnIdSet]);

  // State-driven sign computation: measureSign is recreated whenever any sign
  // input changes — the per-second elapsedMs tick while writing, job and
  // pending-check state, drawer/lightbox/paint/Welcome back overlays, the
  // reading-position Turn, the live view — and this effect re-runs it after
  // each commit. The visible writing timer updates every second while the
  // player sits still, a non-followed send shows its sign without needing
  // another scroll, and overlay/check/Welcome back changes hide and show the
  // sign immediately.
  useEffect(() => {
    measureSign();
  }, [measureSign]);

  // Pin to the bottom while the reader is within the read-at-bottom zone of a
  // live page when the dock grows (for example a hint card appearing), so the
  // last lines move up with the bar instead of going under it.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const dock = dockRef.current;
    if (!dock) return;
    let prevHeight = dock.getBoundingClientRect().height;
    const pinToEnd = () => {
      const nextHeight = dock.getBoundingClientRect().height;
      const grew = nextHeight > prevHeight + 1;
      prevHeight = nextHeight;
      if (!grew) return;
      // Mid-ramp guard: the pin never fires while the phone bar is partially
      // open (0 < p < 1). Only a fully compact or fully open bar may pin.
      if (isPhoneLayout) {
        const p = parseFloat(dock.dataset.p ?? "0");
        if (p > 0 && p < 1) return;
      }
      const scroller = scrollRef.current;
      if (!scroller || !stickBottomRef.current || !isLiveView || campaignTab !== "play") return;
      const dist = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      if (dist <= 1 || dist > 240) return;
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
    };
    const observer = new ResizeObserver(pinToEnd);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [campaignTab, isLiveView, isPhoneLayout]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || campaignTab !== "play") return;
    let raf = 0;
    // Real input listeners: wheel, touch and scroll keys mark deliberate user
    // scrolls. They always override programmatic suppression. Scrollbar drags
    // fire no input events and are covered by the guard's default-deliberate
    // classification when no suppression is active.
    const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
    const onRealInput = () => {
      scrollIntentRef.current = noteRealScrollInput(scrollIntentRef.current, performance.now());
    };
    const onTouchStart = () => {
      scrollIntentRef.current = noteTouchScrollSession(scrollIntentRef.current, true, performance.now());
    };
    const onTouchEnd = () => {
      scrollIntentRef.current = noteTouchScrollSession(scrollIntentRef.current, false, performance.now());
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) onRealInput();
    };
    // Every scroll event: classify it with the intent guard. Deliberate user
    // scrolls cancel a followed send and reduce phone bar events; programmatic
    // and layout-induced scrolls only re-measure and sync the bar's position
    // tracking, so they never cancel or release anything.
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const now = performance.now();
        const intent = reduceScrollIntent({ state: scrollIntentRef.current, nowMs: now });
        scrollIntentRef.current = intent.state;
        const current = scrollRef.current;
        // Feed every scroll movement (deliberate or programmatic) through the
        // pure send-follow transition while a send is followed: deliberate
        // upward deltas accumulate toward cancellation, downward movement
        // resets the run, and programmatic movement only re-syncs the position
        // baseline so a later real scroll is measured from the actual position.
        if (current && sendFollowRef.current.following) {
          sendFollowRef.current = noteSendFollowScroll({
            state: sendFollowRef.current,
            scrollTop: current.scrollTop,
            deliberate: intent.deliberate,
            clientHeight: current.clientHeight,
            scrollHeight: current.scrollHeight,
            // Read after the intent state assignment above, so this frame's
            // own input events count as fresh.
            inputSeq: scrollIntentRef.current.inputSeq,
          }).state;
        }
        measureScrollState();
        measureReadMarks();
        measureSignRef.current();
        // Story-end progress is measured once per frame and shared by both
        // phone-bar consumers; tap/focus call sites measure on demand.
        const scrollProgress = phoneBarModeActiveRef.current ? phoneBarScrollProgressNow() : undefined;
        if (intent.deliberate) {
          handlePhoneBarScroll(scrollProgress);
        } else if (current && phoneBarModeActiveRef.current) {
          // Programmatic/layout movement: keep the reducer's position tracking
          // honest without counting it as a gesture.
          phoneBarStateRef.current = phoneBarReduce({
            state: phoneBarStateRef.current,
            event: { kind: "scroll-position", scrollTop: current.scrollTop },
          });
        }
        layoutPhoneBar(false, scrollProgress);
      });
    };
    // Layout/resize/observer triggers: re-measure and lay out, guard the
    // scroll intent against any clamping they cause, but NEVER reduce scroll
    // events — programmatic and visual-viewport changes are not intentional
    // user scroll.
    const onLayoutChange = () => {
      scrollIntentRef.current = noteLayoutScrollGuard(scrollIntentRef.current, performance.now());
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        measureScrollState();
        measureReadMarks();
        measureSignRef.current();
        measurePhoneBar();
        layoutPhoneBar(false);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onRealInput, { passive: true, capture: true });
    scroller.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    scroller.addEventListener("touchmove", onRealInput, { passive: true, capture: true });
    scroller.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
    scroller.addEventListener("touchcancel", onTouchEnd, { passive: true, capture: true });
    scroller.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("resize", onLayoutChange);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => onLayoutChange()) : null;
    observer?.observe(scroller);
    measureScrollState();
    measurePhoneBar();
    layoutPhoneBar(false);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onRealInput, { capture: true });
      scroller.removeEventListener("touchstart", onTouchStart, { capture: true });
      scroller.removeEventListener("touchmove", onRealInput, { capture: true });
      scroller.removeEventListener("touchend", onTouchEnd, { capture: true });
      scroller.removeEventListener("touchcancel", onTouchEnd, { capture: true });
      scroller.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("resize", onLayoutChange);
    };
  }, [
    campaignTab,
    currentPage?.key,
    isLiveView,
    isPhoneLayout,
    liveActionReady,
    measureScrollState,
    measureReadMarks,
    measurePhoneBar,
    handlePhoneBarScroll,
    layoutPhoneBar,
    phoneBarScrollProgressNow,
    chunks.length,
    slimState.visible,
  ]);

  // Initial placement and new-turn framing.
  const initialFramedRef = useRef<string | null>(null);
  // The New-turn arrival baseline keeps the previous latest Turn ID together
  // with the campaign and line scope it was processed under, as one object.
  // A campaign or line change cannot consume the new scope against the
  // previous chain: the baseline advances only when this effect processes a
  // page that reflects the current scope (decideArrivalRun in pure.ts), so a
  // line switch records no marker even when the previous latest Turn is
  // still on the new chain (a shared chain).
  const arrivalBaselineRef = useRef<ArrivalBaseline>({ campaignId, lineKey, latestTurnId: null });
  // Complete story-covering overlay state for arrival framing (the same set
  // the sign model hides under), mirrored into a ref so a scheduled frame
  // re-checks it at fire time: an overlay that opens between the effect run
  // and the frame still prevents the programmatic scroll.
  const arrivalOverlayOpenRef = useRef(false);
  arrivalOverlayOpenRef.current = drawerOpen || lightboxOpen || paintOpen || autoReviewOpen || returnCardOpen;
  useEffect(() => {
    if (campaignTab !== "play" || !currentPage || currentPage.turns.length === 0) return;
    const lastTurn = currentPage.turns[currentPage.turns.length - 1];
    if (!lastTurn) return;
    const scroller = scrollRef.current;
    if (!scroller) return;

    const decision = decideArrivalRun({
      baseline: arrivalBaselineRef.current,
      campaignId,
      lineKey,
      lastTurnId: lastTurn.id,
      chainTurnIds: chainTurnIdSet,
      isLiveView,
      initialFramed: initialFramedRef.current !== null,
      // The loaded page reflects the current head only when no reader fetch
      // is in flight and the loaded tip is the current head. While a campaign
      // or line change's replacement chunks are still in flight the page
      // still shows the previous chain, and the run must consume nothing.
      scopeCurrent: !readerLoading && loadedTipTurnId === headTurnId,
    });
    arrivalBaselineRef.current = decision.baseline;

    if (decision.kind === "initial") {
      initialFramedRef.current = `${currentPage.key}:${lastTurn.id}`;
      lookInstantUntilRef.current = Date.now() + LOOK_INSTANT_WINDOW_MS;
      const raf = requestAnimationFrame(() => {
        if (returnOpenRef.current) {
          measureReadMarks();
          return;
        }
        scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
        const cb = checkPanelRef.current;
        if (cb && isLiveView) {
          const sr = scroller.getBoundingClientRect();
          const r = cb.getBoundingClientRect();
          scroller.scrollTop = Math.max(0, scroller.scrollTop + (r.top - sr.top) - 14);
        } else if (isLiveView) {
          scroller.scrollTop = scroller.scrollHeight;
        } else {
          scroller.scrollTop = 0;
        }
        setActiveTurnId(isLiveView ? lastTurn.id : (currentPage.turns[0]?.id ?? lastTurn.id));
        if (!cb || !isLiveView) {
          const article = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(lastTurn.id)}"]`);
          if (article) {
            const sr = scroller.getBoundingClientRect();
            const r = article.getBoundingClientRect();
            scroller.scrollTop = Math.max(0, scroller.scrollTop + (r.top - sr.top) - 18);
          }
        }
        measureScrollState();
        measureReadMarks();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (decision.kind !== "arrival") return;

    // Ordinary Say/Do send arrivals frame only while that send is still
    // followed — an unfollowed send never uses the proximity rule, so a
    // rereading player is never moved. Any other arrival keeps the
    // near-bottom rule.
    const ordinarySend = sendFollowRef.current.ordinaryPending;
    const frame = shouldFrameArrival({
      ordinarySendArrival: ordinarySend,
      stillFollowing: sendFollowRef.current.following,
      distFromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      overlayOpen: drawerOpen || lightboxOpen || paintOpen || autoReviewOpen || returnCardOpen,
    });
    clearSendFollowState();
    if (ordinarySend) {
      // The player requested this Turn themselves: New turn never shows for
      // it (Latest turn may while the reader is below), so remember it for
      // the derived eligibility in measureSign.
      ownSendArrivalIdsRef.current.add(lastTurn.id);
    }
    if (frame) {
      const raf = requestAnimationFrame(() => {
        // Re-check at fire time: an overlay that opened since this run still
        // prevents the scroll. The effect deps cancel the frame on overlay
        // changes; this covers the same-frame gap.
        if (arrivalOverlayOpenRef.current) return;
        const article = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(lastTurn.id)}"]`);
        if (article) {
          scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
          const sr = scroller.getBoundingClientRect();
          const r = article.getBoundingClientRect();
          scroller.scrollTop = Math.max(0, scroller.scrollTop + (r.top - sr.top) - 18);
        }
      });
      return () => cancelAnimationFrame(raf);
    }
    // The reader was away: record the arrived Turn so the sign can offer
    // "New turn ↓" until its first line comes into view. Record based on
    // whether framing ACTUALLY happened — when frame=true but a story-covering
    // overlay prevented it, a non-own arrival is still recorded so the
    // correct sign appears when the overlay closes. The sign model hides
    // under overlays and the state-driven re-measure shows the correct sign
    // when the overlay closes, so the arrival is never forgotten. The
    // decision records only for a genuine append on the same campaign and
    // line (the previous latest Turn still on the current chain, no scope
    // change): a chain replacement such as a line switch records no marker,
    // even on a shared chain, so eligibility falls back to the actual
    // current latest Turn. An own Send (the player requested the Turn) never
    // records the marker — New turn never shows for their own Turn, from
    // either source, regardless of overlays.
    unreadArrivedTurnIdRef.current = decision.recordMarker && !ordinarySend ? lastTurn.id : null;
    measureSignRef.current();
  }, [
    campaignTab,
    currentPage,
    isLiveView,
    readerLoading,
    reducedMotion,
    drawerOpen,
    lightboxOpen,
    paintOpen,
    autoReviewOpen,
    returnCardOpen,
    chainTurnIdSet,
    campaignId,
    lineKey,
    loadedTipTurnId,
    headTurnId,
    measureScrollState,
    measureReadMarks,
  ]);

  // Send reveal: when a followed send's waiting block renders, bring it fully
  // into view above the fade (the scroller's scroll-padding-bottom keeps it
  // clear) and move focus to the story so a phone keyboard closes. A player
  // who scrolled up on purpose cancelled the follow and is never moved.
  useEffect(() => {
    if (!actJobActive || pendingCheck !== null) return;
    if (!sendFollowRef.current.revealPending) return;
    sendFollowRef.current = { ...sendFollowRef.current, revealPending: false };
    let raf = 0;
    let verifyRaf = 0;
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    raf = requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      const block = waitingBlockRef.current;
      if (!scroller || !block || !sendFollowRef.current.following) return;
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
        smooth: !reducedMotion,
      });
      block.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
      const rootNode = scroller.getRootNode();
      const active = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
      const focusInDock =
        active instanceof HTMLElement && dockRef.current !== null && dockRef.current.contains(active);
      const focusLost = active === null || active === document.body;
      if (focusInDock || focusLost) scroller.focus({ preventScroll: true });

      // Settled verification stays alive while the follow holds. The waiting
      // block's geometry is not final when the reveal first scrolls: the job
      // details replace the short starting placeholder on the first status
      // poll, hints appear later, and the dock can grow when a hint card
      // mounts, each moving the block or the top fade after the scroll target
      // was already computed. A one-shot verifier exits on its first good
      // measurement and strands the block behind the fade when any of those
      // land afterwards, so late layout changes re-trigger a bounded
      // re-scroll instead. The session ends on deliberate player input,
      // follow loss, a missing block, or an exhausted budget, so it never
      // fights the player.
      const revealStartedAtMs = performance.now();
      let attempts = 0;
      let totalAttempts = 0;
      let lastScrollTop = scroller.scrollTop;
      let stableFrames = 0;
      let sessionActive = true;
      const stopWatching = () => {
        if (verifyRaf !== 0) cancelAnimationFrame(verifyRaf);
        verifyRaf = 0;
      };
      const endSession = () => {
        sessionActive = false;
        stopWatching();
        resizeObserver?.disconnect();
        resizeObserver = null;
      };
      const verify = () => {
        verifyRaf = 0;
        if (cancelled || !sessionActive) return;
        const currentScroller = scrollRef.current;
        const currentBlock = waitingBlockRef.current;
        if (!currentScroller || !currentBlock) {
          endSession();
          return;
        }
        if (currentScroller.scrollTop !== lastScrollTop) {
          lastScrollTop = currentScroller.scrollTop;
          stableFrames = 0;
        } else {
          stableFrames += 1;
        }
        if (stableFrames < 2) {
          verifyRaf = requestAnimationFrame(verify);
          return;
        }
        const dock = dockRef.current;
        const dockTopViewportPx = dock
          ? dock.getBoundingClientRect().top
          : currentScroller.getBoundingClientRect().bottom;
        const decision = sendRevealCheck({
          aboveFade: waitingBlockAboveDockFade({
            blockBottomViewportPx: currentBlock.getBoundingClientRect().bottom,
            dockTopViewportPx,
          }),
          following: sendFollowRef.current.following,
          realInputSinceReveal: scrollIntentRef.current.lastRealInputAtMs > revealStartedAtMs,
          attempts,
          totalAttempts,
          maxAttempts: SEND_REVEAL_MAX_RESCROLLS,
          maxTotalAttempts: SEND_REVEAL_MAX_TOTAL_RESCROLLS,
        });
        attempts = decision.attempts;
        totalAttempts = decision.totalAttempts;
        if (decision.action === "stop") {
          endSession();
          return;
        }
        if (decision.action === "settled") {
          // Geometry is good: park the frame watcher and keep only the layout
          // observers, so a late change opens a fresh bounded episode.
          stopWatching();
          return;
        }
        scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
          smooth: !reducedMotion,
        });
        currentBlock.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: reducedMotion ? "auto" : "smooth",
        });
        stableFrames = 0;
        lastScrollTop = currentScroller.scrollTop;
        verifyRaf = requestAnimationFrame(verify);
      };
      const scheduleCheck = () => {
        if (cancelled || !sessionActive || verifyRaf !== 0) return;
        stableFrames = 0;
        const currentScroller = scrollRef.current;
        if (currentScroller) lastScrollTop = currentScroller.scrollTop;
        verifyRaf = requestAnimationFrame(verify);
      };
      // Late layout changes re-trigger a settled check: the block growing
      // (job details, hints), the dock growing or shrinking (hint cards, the
      // phone bar), and the scroller resizing (clamps).
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(scheduleCheck);
        resizeObserver.observe(block);
        resizeObserver.observe(scroller);
        if (dockRef.current) resizeObserver.observe(dockRef.current);
      }
      scheduleCheck();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(verifyRaf);
      resizeObserver?.disconnect();
    };
  }, [actJobActive, pendingCheck, reducedMotion]);

  // A failed send is brought into view under the same rule as the waiting
  // block: only while the send is still being followed. The sign's failure
  // state is computed by measureSign from DOM presence and visibility, so no
  // separate "failed away" flag is needed here.
  const lastActOutcomeEpochRef = useRef(actOutcomeEpoch);
  useEffect(() => {
    if (actOutcomeEpoch === lastActOutcomeEpochRef.current) return;
    lastActOutcomeEpochRef.current = actOutcomeEpoch;
    const wasFollowing = sendFollowRef.current.following;
    clearSendFollowState();
    // Re-measure the sign so a new failure state is reflected immediately.
    measureSignRef.current();
    if (!wasFollowing) return;
    const raf = requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const box = queryActError(scroller.getRootNode());
      if (!box) return;
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
        smooth: !reducedMotion,
      });
      box.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [actOutcomeEpoch, reducedMotion]);

  // A job that is not an ordinary act send (regeneration, Roll, Back off)
  // supersedes any unconsumed ordinary-send state, so a later arrival is
  // classified by its own kind, never by a stale send.
  const prevTurnJobActiveRef = useRef(turnJobActive);
  useEffect(() => {
    const rose = turnJobActive && !prevTurnJobActiveRef.current;
    prevTurnJobActiveRef.current = turnJobActive;
    if (rose && !actJobActive) {
      clearSendFollowState();
    }
  }, [turnJobActive, actJobActive]);

  // Staged instant reveal framing: when the concealed staged card unfolds into
  // roll result + prose, its DOM height grows well beyond the card and the Roll
  // button unmounts. Pin the live tail to the bottom (never touching focus or
  // modal state) and re-measure scroll/read marks after layout so the revealed
  // Turn is read and an immediate reload does not show a false Welcome back
  // "written while you were away" card over the revealed result.
  const prevStagedFrameRef = useRef<{ id: string | null; staged: boolean }>({ id: null, staged: false });
  useEffect(() => {
    const prev = prevStagedFrameRef.current;
    prevStagedFrameRef.current = { id: latestInstantHeadTurnId, staged: isHeadInstantStaged };
    if (
      !prev.staged ||
      isHeadInstantStaged ||
      prev.id === null ||
      prev.id !== latestInstantHeadTurnId ||
      !isLiveView ||
      campaignTab !== "play"
    ) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
      measureScrollState();
      measureReadMarks();
    });
    return () => cancelAnimationFrame(raf);
  }, [
    isHeadInstantStaged,
    latestInstantHeadTurnId,
    isLiveView,
    campaignTab,
    measureScrollState,
    measureReadMarks,
  ]);

  // Result and chapter announcements from stored reader data. Runs after the
  // commit refresh and reader fetch settle, so it follows the generic "Turn
  // finished." status message and lands in the single polite live region.
  const announcedTurnRef = useRef<string | null>(null);
  const announcedChapterRef = useRef<TurnChapterRef | null>(null);
  useEffect(() => {
    if (allTurns.length === 0) return;
    const latest = allTurns[allTurns.length - 1];
    if (!latest) return;
    if (announcedTurnRef.current === null) {
      announcedTurnRef.current = latest.id;
      announcedChapterRef.current = turnChapterRef(latest);
      return;
    }
    if (announcedTurnRef.current === latest.id) return;
    const previousChapter = announcedChapterRef.current;
    announcedTurnRef.current = latest.id;
    announcedChapterRef.current = turnChapterRef(latest);
    if (latest.id !== headTurnId) return; // A correction head: its own status already announced.
    if (isHeadInstantStaged) return; // Staged instant card announces its stored result on Roll reveal.
    const result = resultAnnouncementForTurn(latest, allTurns);
    const chapter = chapterAdvanceAnnouncement(turnChapterRef(latest), previousChapter);
    const combined = [result, chapter].filter((part): part is string => Boolean(part)).join(" ");
    if (combined) onAnnounce(combined);
  }, [allTurns, headTurnId, isHeadInstantStaged, onAnnounce]);

  const selectPage = (key: string, toLiveOverride?: boolean) => {
    if (!livePage) return;
    const targetIndex = pages.findIndex((page) => page.key === key);
    if (targetIndex < 0) return;
    const target = pages[targetIndex];
    if (!target) return;
    const toLive = toLiveOverride ?? target.key === livePage.key;
    if (returnOpenRef.current) {
      returnOpenRef.current = false;
      setReturnCardOpen(false);
      setReturnModel(null);
    }
    setSelectedPageKey(toLive ? null : target.key);
    setActiveTurnId(toLive ? (latestReaderTurn?.id ?? null) : (target.turns[0]?.id ?? null));
    // Explicit page navigation partially cancels a followed send through the
    // shared pure rule, exactly like a Find or rail jump: the follow and
    // pending reveal clear, the ordinary-send marker stays.
    sendFollowRef.current = cancelSendFollowForNavigation(sendFollowRef.current);
    lookInstantUntilRef.current = Date.now() + LOOK_INSTANT_WINDOW_MS;
    requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
        scrollRef.current.scrollTop = 0;
      }
      scrollRef.current?.focus({ preventScroll: true });
    });
    onAnnounce(pageNavigationAnnouncement(target, { toLive, reducedMotion }));
  };

  const jumpToTurnOnScreen = (turnId: string, focusArticle = false) => {
    // A deliberate Find or rail jump partially cancels a followed send through
    // the same shared path as a page select: the follow and pending reveal
    // clear, the ordinary-send marker stays, so an in-flight ordinary send's
    // arrival cannot fall back to proximity framing and pull the reader away
    // from the chosen target.
    sendFollowRef.current = cancelSendFollowForNavigation(sendFollowRef.current);
    const targetId = turnId;
    let alreadyScrolled = false;
    const activeInRoot = (scroller: HTMLElement): Element | null => {
      const root = scroller.getRootNode();
      return root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    };
    const attemptFocus = (attempt: number) => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const target = scroller.querySelector<HTMLElement>(`article[data-turn-id="${CSS.escape(targetId)}"]`);
      const result = stepTurnJump<HTMLElement>({
        attempt,
        maxAttempts: 30,
        alreadyScrolled,
        target,
        scrollTargetIntoView: (node) => {
          const sr = scroller.getBoundingClientRect();
          const r = node.getBoundingClientRect();
          // Instant placement: focus with preventScroll must never race or
          // cancel a smooth glide and leave the chosen target off-screen.
          scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
          scroller.scrollTo({
            top: Math.max(0, scroller.scrollTop + (r.top - sr.top) - 24),
            behavior: "auto",
          });
          setActiveTurnId(targetId);
          lookInstantUntilRef.current = Date.now() + LOOK_INSTANT_WINDOW_MS;
        },
        focusArticle,
        safeToFocus: (() => {
          const active = activeInRoot(scroller);
          return (
            active === null ||
            active === document.body ||
            active === target ||
            active === drawerTriggerRef.current ||
            (active instanceof HTMLElement && active.dataset.testid === "drawer-close")
          );
        })(),
        focusTarget: (node) => node.focus({ preventScroll: true }),
        isTargetFocused: () => activeInRoot(scroller) === target,
      });
      alreadyScrolled = result.scrolled;
      if (result.nextAction === "retry") {
        window.setTimeout(() => attemptFocus(attempt + 1), 50);
      }
    };
    requestAnimationFrame(() => attemptFocus(0));
  };

  const handleJumpTurn = (turnId: string, _trigger: HTMLButtonElement | null) => {
    setDrawerStack([]);
    const target = allTurns.find((entry) => entry.id === turnId);
    if (target) {
      const ref = turnChapterRef(target);
      const key = `${ref.story}:${ref.chapter}`;
      const targetPage = pages.find((page) => page.key === key);
      if (targetPage && (!livePage || targetPage.key !== livePage.key)) {
        setSelectedPageKey(targetPage.key);
      } else {
        setSelectedPageKey(null);
      }
    }
    setTimeout(() => jumpToTurnOnScreen(turnId), 40);
  };

  const openHereThen = (turnId: string, trigger: HTMLButtonElement) => {
    retireHint("here");
    openDrawer({ kind: "here", turnId }, trigger);
  };

  const openPersonFromHere = (turnId: string, personId: string, trigger: HTMLButtonElement) => {
    openDrawer({ kind: "person", turnId, personId }, trigger);
  };

  // Ideas panel open state is per-head React state starting collapsed (CP4/CP5
  // semantics). The Look ideasHidden preference controls whether the Ideas
  // summary button is on the writing bar: Shown restores it collapsed, Hidden
  // removes it. Only explicit clicks write it. Scroll never writes it.
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [recordsRecoveryConfirmOpen, setRecordsRecoveryConfirmOpen] = useState(false);
  const [ideasHeadTurnId, setIdeasHeadTurnId] = useState<string | null>(headTurnId);
  if (ideasHeadTurnId !== headTurnId) {
    setIdeasHeadTurnId(headTurnId);
    setIdeasOpen(false);
    setRecordsRecoveryConfirmOpen(false);
  }
  const showIdeas =
    isLiveView &&
    liveActionReady &&
    !isHeadInstantStaged &&
    !lookPrefs.ideasHidden &&
    headTurnView !== null &&
    ideasControlVisible({
      turnKind: headTurnView.kind,
      pendingCheckPresent: pendingCheck !== null,
      storyEndChapterCard: currentPage?.chapterCard?.storyEnd === true,
    });
  const headIdeas = headTurnView ? ideaChips(headTurnView.suggestions) : [];

  const patchLookPrefs = useCallback((patch: Partial<LookPreferences>) => {
    const next = patchLookPreferences(patch);
    setLookPrefs(next);
    if (typeof patch.ideasHidden === "boolean") setIdeasOpen(false);
  }, []);

  const handleIdeasToggleClick = () => {
    // The Ideas panel changes the dock height in the coming commit, which
    // resizes the story scroller and can clamp scrollTop; mark the layout
    // guard first so the clamp is never read as a player gesture.
    scrollIntentRef.current = noteLayoutScrollGuard(scrollIntentRef.current, performance.now());
    setIdeasOpen((value) => {
      const next = !value;
      // Closing Ideas by player choice keeps them closed until the bar fully
      // lowers (p=0 resets ideasClosedByPlayerRef). Opening clears the flag.
      ideasClosedByPlayerRef.current = !next;
      return next;
    });
    // The Ideas height change alters the full content height; the post-commit
    // re-measure effect re-measures once the new DOM has rendered.
  };
  const recordsFailure = headTurnView ? recordsFailureNotice(headTurnView.notices) : null;
  const recordsRecoveryEligible = recordsRecoveryRegenerateEligible(headTurnView?.kind);
  const recordsFailureTarget = recordsFailureCorrectionTarget(headTurnView?.stateAfter);
  const planOutputExhausted = planOutputExhaustedNotice(headTurnView?.stateAfter);

  // ambientTurn feeds sceneBarTurn (masthead, Here & Now, dock) and keeps the
  // original activeTurnId reading line (35% stage). The look Turn uses a
  // separate lookBoundaryTurn from the 55% visible-viewport boundary rule.
  const ambientTurn =
    currentPage?.turns.find((turn) => turn.id === activeTurnId) ??
    (isLiveView
      ? (currentPage?.turns[currentPage.turns.length - 1] ?? null)
      : (currentPage?.turns[0] ?? null));
  const lookBoundaryTurn =
    currentPage?.turns.find((turn) => turn.id === lookBoundaryTurnId) ??
    (isLiveView
      ? (currentPage?.turns[currentPage.turns.length - 1] ?? null)
      : (currentPage?.turns[0] ?? null));
  const liveCurrentTurn = useMemo(
    () =>
      liveCurrentReaderProjection(latestReaderTurn, headTurnView, { tipConfirmedCurrent: liveActionReady }),
    [latestReaderTurn, headTurnView, liveActionReady],
  );
  // Correction-corrected scene/hereNow on the base story Turn (base id, recap,
  // chapter card unchanged) shared by Story so far, Find, Welcome back, and
  // person resolution. Read flags still key to the base Turn IDs below.
  const projectedSourceTurns = useMemo(
    () => baseTurnsWithLiveCurrentProjection(allTurns, latestReaderTurn, headTurnView, liveCurrentTurn),
    [allTurns, headTurnView, latestReaderTurn, liveCurrentTurn],
  );
  const projectedSourceById = useMemo(
    () => new Map(projectedSourceTurns.map((turn) => [turn.id, turn] as const)),
    [projectedSourceTurns],
  );
  const stagedTurnIndexInAll = latestInstantHeadTurnId
    ? allTurns.findIndex((entry) => entry.id === latestInstantHeadTurnId)
    : -1;
  const preStagedTurn =
    isHeadInstantStaged && stagedTurnIndexInAll > 0 ? (allTurns[stagedTurnIndexInAll - 1] ?? null) : null;
  const currentLiveForUi = isLiveView ? (preStagedTurn ?? liveCurrentTurn ?? latestReaderTurn) : null;
  const rail = useMemo(() => buildRailModel(pages, currentPage?.key ?? null), [pages, currentPage?.key]);

  // Named lines from Progress plus read-only public line summaries for labels.
  const progressLines = useMemo(() => detail.progress?.lines ?? [], [detail.progress?.lines]);
  const activeLineName = activeLineDisplayName(progressLines, activeLineId);
  const activeLineRecord = activeProgressLine(progressLines, activeLineId);
  const [lineSummaries, setLineSummaries] = useState<LineSummaryView[]>([]);
  const [maxLines, setMaxLines] = useState<number>(LINES_MAX);
  const [lineActionBusy, setLineActionBusy] = useState(false);
  const lineActionBusyRef = useRef(false);
  const [lineBusyLineId, setLineBusyLineId] = useState<string | null>(null);
  const [lineActionError, setLineActionError] = useState<string | null>(null);
  const [branchError, setBranchError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getLines(campaignId, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setLineSummaries(response.lines);
        setMaxLines(response.maxLines);
      })
      .catch(() => {
        // Basic Progress line records still render without summary labels.
      });
    return () => controller.abort();
  }, [campaignId, historyEpoch, headTurnId, activeLineId]);

  useEffect(
    () => () => {
      markedAbortRef.current?.abort();
      archiveAbortRef.current?.abort();
      jumpAbortRef.current?.abort();
    },
    [],
  );

  const lineSummariesForUi = useMemo<LineSummaryView[]>(
    () =>
      progressLines.map((pl) => {
        const found = lineSummaries.find(
          (line) =>
            line.id === pl.id &&
            line.tipTurnId === pl.tipTurnId &&
            line.forkTurnId === pl.forkTurnId &&
            line.name === pl.name,
        );
        return (
          found ?? {
            id: pl.id,
            name: pl.name,
            forkTurnId: pl.forkTurnId,
            tipTurnId: pl.tipTurnId,
            fork: null,
            tip: null,
          }
        );
      }),
    [progressLines, lineSummaries],
  );

  const otherRailLines = useMemo(
    () => otherLinesForRail(lineSummariesForUi, activeLineId, currentPage?.key ?? null, allTurns),
    [lineSummariesForUi, activeLineId, currentPage?.key, allTurns],
  );

  // Bookmarks: reader flags plus this tab's confirmed writes / conflict reads.
  const [bookmarkOverrides, setBookmarkOverrides] = useState<Record<string, BookmarkFlagState>>({});
  const bookmarkBusyRef = useRef<Set<string>>(new Set());
  const [bookmarkBusyIds, setBookmarkBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [bookmarkErrors, setBookmarkErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    setBookmarkOverrides({});
    setBookmarkErrors({});
  }, [campaignId]);

  const baseBookmarks = useMemo(() => bookmarkFlagMapFromTurns(allTurns), [allTurns]);
  const bookmarks = useMemo(
    () => ({ ...baseBookmarks, ...bookmarkOverrides }),
    [baseBookmarks, bookmarkOverrides],
  );

  const runBookmarkToggle = async (turnId: string) => {
    if (bookmarkBusyRef.current.has(turnId)) return;
    const current = bookmarkFlagFor(bookmarks, turnId);
    const desiredMarked = !current.marked;
    bookmarkBusyRef.current.add(turnId);
    setBookmarkBusyIds(new Set(bookmarkBusyRef.current));
    setBookmarkErrors((previous) => {
      const next = { ...previous };
      delete next[turnId];
      return next;
    });
    try {
      const saved = await patchTurnBookmark(campaignId, turnId, {
        marked: desiredMarked,
        expectedBookmarkRevision: current.revision,
      });
      setBookmarkOverrides((previous) => ({
        ...previous,
        [turnId]: { marked: saved !== null, revision: saved?.revision ?? null },
      }));
      onAnnounce(saved ? "Moment marked. It is kept in Marked." : "Mark removed.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.status === 409 && mapped.kind === "conflict") {
        try {
          const fresh = await getTurnBookmark(campaignId, turnId);
          setBookmarkOverrides((previous) => ({
            ...previous,
            [turnId]: { marked: fresh !== null, revision: fresh?.revision ?? null },
          }));
          onAnnounce("The bookmark changed elsewhere. The current mark is shown; press again to change it.");
        } catch (refreshError: unknown) {
          const message = toMappedError(refreshError).message;
          setBookmarkErrors((previous) => ({ ...previous, [turnId]: message }));
          onAnnounce(message);
        }
      } else {
        setBookmarkErrors((previous) => ({ ...previous, [turnId]: mapped.message }));
        onAnnounce(mapped.message);
      }
    } finally {
      bookmarkBusyRef.current.delete(turnId);
      setBookmarkBusyIds(new Set(bookmarkBusyRef.current));
    }
  };

  const markedSourceTurns = useMemo(
    () => turnsUpToPage(allTurns, currentPage?.turns ?? []),
    [allTurns, currentPage],
  );
  const markedTurns = useMemo(
    () => markedSourceTurns.filter((turn) => bookmarkFlagFor(bookmarks, turn.id).marked),
    [markedSourceTurns, bookmarks],
  );

  // Loads older reader pages on this same tip chain (read-only) so Marked
  // includes earlier chapters' marks up to the page on screen. Never moves
  // head and never creates or touches lines.
  const loadMarkedOlderPages = useCallback(async () => {
    const epoch = ++markedEpochRef.current;
    markedAbortRef.current?.abort();
    const controller = new AbortController();
    markedAbortRef.current = controller;
    setMarkedLoading(true);
    setMarkedError(null);
    try {
      for (let guard = 0; guard < 80; guard += 1) {
        const currentChunks = chunksRef.current;
        const cursor = currentChunks[currentChunks.length - 1]?.before ?? null;
        if (cursor === null) break;
        const expectedTip = currentChunks[0]?.tipTurnId ?? null;
        const page = await getReader(
          campaignId,
          {
            before: cursor,
            ...(expectedTip !== null ? { tipTurnId: expectedTip } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted || epoch !== markedEpochRef.current) return;
        if (!canAppendEarlierChunk(currentChunks, page, cursor, expectedTip) || page.before === cursor) {
          break;
        }
        const next = [...currentChunks, page];
        chunksRef.current = next;
        setChunks(next);
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || epoch !== markedEpochRef.current) return;
      setMarkedError(toMappedError(error).message);
    } finally {
      if (epoch === markedEpochRef.current && !controller.signal.aborted) {
        setMarkedLoading(false);
        if (markedAbortRef.current === controller) markedAbortRef.current = null;
      }
    }
  }, [campaignId]);

  const openMarked = (trigger: HTMLButtonElement) => {
    retireHint("records");
    setMarkedError(null);
    openDrawer({ kind: "marked" }, trigger);
    void loadMarkedOlderPages();
  };

  const openLinesDrawer = (trigger: HTMLElement | null) => {
    setLineActionError(null);
    openDrawer({ kind: "lines" }, trigger);
  };

  const runSelectLineById = async (lineId: string) => {
    if (lineActionBusyRef.current || turnJobActive || resolutionJobActive || sending) return;
    const targetLine = lineSummariesForUi.find((line) => line.id === lineId);
    lineActionBusyRef.current = true;
    setLineActionBusy(true);
    setLineBusyLineId(lineId);
    setLineActionError(null);
    try {
      const result = await selectLine(campaignId, lineId, { expectedHeadRequestId: headRequestId });
      if (result.lines) setLineSummaries(result.lines);
      if (result.maxLines) setMaxLines(result.maxLines);
      await onRefreshCampaignDetail();
      setSelectedPageKey(null);
      closeDrawer();
      onAnnounce(`Now on ${targetLine?.name ?? "that line"}.`);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      const decision = decideHeadMoveError(mapped);
      setLineActionError(mapped.message);
      onAnnounce(mapped.message);
      if (decision.refreshHead || decision.refreshHistory || mapped.kind === "lines_full") {
        await onRefreshCampaignDetail();
      }
    } finally {
      lineActionBusyRef.current = false;
      setLineActionBusy(false);
      setLineBusyLineId(null);
    }
  };

  const openBranchDrawerForTurn = (turnId: string, trigger: HTMLElement | null) => {
    setBranchError(null);
    openDrawer({ kind: "branch", turnId }, trigger);
  };

  const [focusComposerAfterBranch, setFocusComposerAfterBranch] = useState(false);
  useEffect(() => {
    if (!liveActionReady || !focusComposerAfterBranch) return;
    setFocusComposerAfterBranch(false);
    // Touch: open the bar to p=1 and focus the Say/Do group, never the
    // textarea. Desktop keeps the existing textarea focus. Match the Continue
    // draft pattern: scroll to the story end under the programmatic-scroll
    // guard, then focus after the bar animation settles.
    if (isPhoneLayout && isTouch) {
      pinPhoneBarOpen();
      requestAnimationFrame(() => {
        const scroller = scrollRef.current;
        if (scroller) {
          scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
            smooth: !reducedMotion,
          });
          scroller.scrollTo({
            top: scroller.scrollHeight,
            behavior: reducedMotion ? "auto" : "smooth",
          });
        }
        window.setTimeout(() => {
          // The bar animates open over PHONE_BAR_ANIMATE_MS; the composer
          // region stays inert until p crosses PHONE_BAR_OPEN_INERT_BELOW.
          // Poll briefly for the inert to clear before focusing, falling back
          // to the scroller so focus never drops to body.
          let attempts = 0;
          const tryFocus = () => {
            const ig = intentGroupRef.current;
            if (ig && canReceiveFocus(ig)) {
              ig.focus({ preventScroll: true });
              const rootNode = ig.getRootNode();
              const active = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
              if (active === ig) return;
            }
            if (++attempts < 20) {
              window.setTimeout(tryFocus, 100);
            } else if (canReceiveFocus(scrollRef.current)) {
              scrollRef.current.focus({ preventScroll: true });
            }
          };
          tryFocus();
        }, 60);
      });
      return;
    }
    if (isPhoneLayout) {
      pinPhoneBarOpen();
    }
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
  }, [liveActionReady, isPhoneLayout, isTouch, remeasurePhoneBar, focusComposerAfterBranch]);

  const runStartBranch = async (fromTurnId: string, name: string, fromLabel: string) => {
    if (lineActionBusyRef.current) return;
    lineActionBusyRef.current = true;
    setLineActionBusy(true);
    setBranchError(null);
    try {
      const result = await createLine(campaignId, {
        name,
        fromTurnId,
        expectedHeadRequestId: headRequestId,
      });
      if (result.lines) setLineSummaries(result.lines);
      if (result.maxLines) setMaxLines(result.maxLines);
      // A new line branched from a Turn you already read starts with the read
      // prefix up to that branch Turn, never with unread recaps or "New turn"
      // on a Turn you just read. Branching at an unread Turn seeds nothing past
      // the last read Turn.
      if (result.lineId) {
        const seedMark = initialBranchLineReadMark({
          chainTurns: allTurns,
          sourceReadMark: readMark,
          fromTurnId,
        });
        if (seedMark) writeLineReadMark(campaignId, result.lineId, seedMark);
      }
      await onRefreshCampaignDetail();
      setFocusComposerAfterBranch(true);
      setSelectedPageKey(null);
      closeDrawer();
      const createdName = result.lines?.find((line) => line.id === result.lineId)?.name ?? name;
      onAnnounce(`New line started: ${createdName}. You are at ${fromLabel}.`);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setBranchError(mapped.message);
      onAnnounce(mapped.message);
      if (mapped.status === 409 || mapped.kind === "head_conflict" || mapped.kind === "job_running") {
        await onRefreshCampaignDetail();
      }
    } finally {
      lineActionBusyRef.current = false;
      setLineActionBusy(false);
    }
  };

  const branchJobBusy = turnJobActive || resolutionJobActive || sending;
  const branchButtonDisabled = branchJobBusy || lineActionBusy;
  const branchButtonReason = branchButtonDisabled
    ? lineActionBusy
      ? "Changing lines. Your choice is being saved."
      : "Finish or cancel the turn in progress before starting a line."
    : null;

  const isLiveChapterClosed = Boolean(isLiveView && currentPage?.chapterCard && !isHeadInstantStaged);
  const closingTurnId =
    isLiveChapterClosed && currentPage
      ? (currentPage.turns[currentPage.turns.length - 1]?.id ?? currentPage.key)
      : null;
  const [turnedClosingIds, setTurnedClosingIds] = useState<Record<string, true>>({});
  const chapterTurnedLocally = closingTurnId !== null && turnedClosingIds[closingTurnId] === true;
  const dockChapterClosed = isLiveChapterClosed && !chapterTurnedLocally;

  // The gradual phone bar applies only in this exact mode: phone layout, live
  // page, action ready, no pending check, chapter not closed. Every phone-bar
  // measure/layout path gates on the ref, so inline height/overflow/inert can
  // never leak to desktop, earlier pages, pending checks, chapter-closed
  // state or unmount.
  const phoneBarModeActive = Boolean(
    isPhoneLayout && isLiveView && liveActionReady && !pendingCheck && !dockChapterClosed,
  );
  phoneBarModeActiveRef.current = phoneBarModeActive;

  // Cleans up inline styles whenever phone-bar mode stops applying, so a
  // compact phone can never leave the desktop composer, an earlier-page
  // page-bar or a chapter-closed dock at height 0 and inert.
  useEffect(() => {
    if (!phoneBarModeActive) {
      clearPhoneBarInlineStyles();
      setPhoneBarP(0);
    }
  }, [phoneBarModeActive, clearPhoneBarInlineStyles]);
  useEffect(() => () => clearPhoneBarInlineStyles(), [clearPhoneBarInlineStyles]);

  // A new Turn, page, layout or mode change resets the phone bar to follow
  // mode and re-measures when the mode is active.
  const latestTurnIdForPhone = latestReaderTurn?.id ?? null;
  const pageKeyForPhone = currentPage?.key ?? null;
  useEffect(() => {
    phoneBarStateRef.current = initialPhoneBarState();
    ideasClosedByPlayerRef.current = false;
    scrollIntentRef.current = initialScrollIntentState();
    if (phoneBarModeActiveRef.current) remeasurePhoneBar(false);
  }, [latestTurnIdForPhone, pageKeyForPhone, isPhoneLayout, phoneBarModeActive, remeasurePhoneBar]);

  // Derived interactability view of the gradual phone bar for hint context:
  // the composer counts as visible when it is NOT inert (p >= 0.2), the strip
  // when it is NOT inert (p <= 0.8). Mid-ramp both can be visible.
  const phoneBarInert = phoneBarInertState(isPhoneLayout ? phoneBarP : 1);
  const phoneComposerInteractive = isPhoneLayout ? !phoneBarInert.openInert : true;
  const phoneStripInteractive = isPhoneLayout ? !phoneBarInert.stripInert : false;

  const lastReadContextTurn = useMemo(
    () => lastReadTurnExcluding(allTurns, readMark, latestReaderTurn?.id ?? null),
    [allTurns, readMark, latestReaderTurn?.id],
  );
  // While the latest live Turn is unread (and not an explicitly revealed instant
  // Turn), masthead, dock Here & Now, and their Here & Now drawer only use read
  // material — never the unread Turn's location, people, or records.
  const latestLiveTurnHidden = Boolean(
    isLiveView &&
    latestReaderTurn !== null &&
    !latestTurnRead &&
    !revealedInstantIds.has(latestReaderTurn.id),
  );
  const sceneBarTurn = selectSceneContextTurn({
    isLiveView,
    instantStaged: isHeadInstantStaged,
    instantPreStagedTurn: preStagedTurn,
    latestLiveTurnHidden,
    preferredTurn: currentLiveForUi ?? ambientTurn ?? latestReaderTurn,
    lastReadTurn: lastReadContextTurn,
  });
  // Short display label for the scene bar location. The full stored text
  // stays in title attributes, aria labels, and the Here & Now detail views.
  const sceneBarLocationLabel = sceneBarTurn ? shortPlaceLabel(sceneBarTurn.scene.location) : "";
  const sceneBarLocationTitle =
    sceneBarTurn !== null && sceneBarLocationLabel !== sceneBarTurn.scene.location
      ? sceneBarTurn.scene.location
      : undefined;
  const sceneNames = sceneBarTurn ? sceneBarTurn.hereNow.people.map((p) => p.label) : [];

  // Hints evaluate over obvious React state only (no getClientRects, no DOM
  // queries). slotTurnId is only set on the live Play tab so an earlier page
  // hides hints without claiming a new Turn. Hints also hide under modals and
  // the inline Welcome back card without consuming the Turn's hint slot.
  const playerActCount = useMemo(
    () => allTurns.reduce((count, turn) => count + (turn.kind === "act" ? 1 : 0), 0),
    [allTurns],
  );
  // Conceal the staged instant Turn from scene-run counting and suppress all
  // hint claiming/display while staged. First hint on this Turn can claim only
  // after Roll reveal completes.
  const sceneRunCountForHints = useMemo(() => {
    if (!currentPage) return 0;
    const turns =
      isHeadInstantStaged && latestInstantHeadTurnId
        ? currentPage.turns.filter((entry) => entry.id !== latestInstantHeadTurnId)
        : currentPage.turns;
    return placeRunsForTurns(turns).length;
  }, [currentPage, isHeadInstantStaged, latestInstantHeadTurnId]);
  const chapterCountForHints = useMemo(() => hintChapterCountForPages(pages), [pages]);
  const hintContext = useMemo<HintContext>(() => {
    const isPlayTabNow = campaignTab === "play";
    const isLiveNow = isLiveView;
    const composerBarVisible = Boolean(
      isLiveNow && liveActionReady && !dockChapterClosed && phoneComposerInteractive,
    );
    return {
      enabled: lookPrefs.hints,
      isPlayTab: isPlayTabNow,
      isLiveView: isLiveNow,
      slotTurnId:
        isPlayTabNow &&
        isLiveNow &&
        !isHeadInstantStaged &&
        liveActionReady &&
        !readerLoading &&
        headTurnId !== null
          ? headTurnId
          : null,
      overlayOpen: drawerOpen || lightboxOpen || paintOpen || autoReviewOpen || returnCardOpen,
      pendingCheck: pendingCheck !== null,
      checkResolving: resolutionJobActive,
      backOffAllowed: pendingCheck ? pendingCheckBackOffAllowed(pendingCheck) : false,
      canWriteNow: Boolean(liveActionReady && !composerLocked && !sending && !actJobActive),
      composerBarVisible,
      composerInputVisible: composerBarVisible && pendingCheck === null,
      dockStripVisible: Boolean(
        isPhoneLayout &&
        isLiveNow &&
        liveActionReady &&
        currentPage !== null &&
        !pendingCheck &&
        phoneStripInteractive,
      ),
      hereBarVisible: composerBarVisible,
      mastHereVisible: Boolean(isPlayTabNow && sceneBarTurn !== null),
      ideasControlAvailable: showIdeas,
      playerActCount,
      sceneRunCount: sceneRunCountForHints,
      chapterCount: chapterCountForHints,
      ideasOpen,
      ideasAuto: false,
      awayFromBottom,
      readingEarlierTurn: Boolean(isLiveNow && readingEarlierTurns),
      wideRail: isWideRail,
    };
  }, [
    actJobActive,
    awayFromBottom,
    autoReviewOpen,
    campaignTab,
    composerLocked,
    chapterCountForHints,
    currentPage,
    dockChapterClosed,
    drawerOpen,
    headTurnId,
    ideasOpen,
    isHeadInstantStaged,
    isLiveView,
    isPhoneLayout,
    isWideRail,
    lightboxOpen,
    paintOpen,
    liveActionReady,
    lookPrefs.hints,
    pendingCheck,
    phoneComposerInteractive,
    phoneStripInteractive,
    playerActCount,
    sceneRunCountForHints,
    readerLoading,
    readingEarlierTurns,
    resolutionJobActive,
    returnCardOpen,
    sceneBarTurn,
    sending,
    showIdeas,
  ]);
  const hintEval = useMemo(() => evaluateHintState(hintState, hintContext), [hintContext, hintState]);
  useEffect(() => {
    if (sameHintState(hintEval.state, hintState)) return;
    const merged = writeHintBrowserState(hintEval.state);
    hintStateRef.current = merged;
    setHintState(merged);
  }, [hintEval.state, hintState]);

  const visibleHintId = hintEval.visibleHintId;
  const activeHintView: HintViewModel | null = visibleHintId ? hintViewFor(visibleHintId, hintContext) : null;
  const dockHintView = activeHintView && activeHintView.where === "dock" ? activeHintView : null;
  const streamHintView = activeHintView && activeHintView.where === "stream" ? activeHintView : null;
  const hintTargets = useMemo(
    () => new Set<HintTargetKey>(visibleHintId ? hintTargetKeys(visibleHintId, hintContext) : []),
    [hintContext, visibleHintId],
  );

  // Post-commit re-measure: Ideas and hint DOM changes land only after React
  // commits them, so measuring in the click handlers reads stale heights.
  // This effect runs after each commit and re-measures + re-lays out (with the
  // designed animation) whenever the bar's content height inputs changed:
  // Ideas open/closed (a new head resets it, which retriggers here), the Ideas
  // control appearing, and hint show/hide/switch. Strip-opening Ideas and
  // closing/reopening Ideas therefore cannot clip the panel or leave fullH
  // stale, and showing or hiding a hint re-measures and animates.
  const barContentPrevRef = useRef({
    ideasOpen: false,
    visibleHintId: null as string | null,
    showIdeas: false,
  });
  useEffect(() => {
    const prev = barContentPrevRef.current;
    const next = { ideasOpen, visibleHintId, showIdeas };
    barContentPrevRef.current = next;
    if (!phoneBarModeActiveRef.current) return;
    if (
      prev.ideasOpen === next.ideasOpen &&
      prev.visibleHintId === next.visibleHintId &&
      prev.showIdeas === next.showIdeas
    ) {
      return;
    }
    remeasurePhoneBar(true);
  });

  const dismissHint = (id: HintId) => {
    retireHint(id);
    requestAnimationFrame(() => {
      // Focus a target only when it is visible and non-inert; otherwise fall back
      // to the story scroller so focus never drops to body or a hidden control.
      const focusOrScroller = (target: HTMLElement | null) => {
        if (canReceiveFocus(target)) {
          target.focus({ preventScroll: true });
          const rootNode = target.getRootNode();
          const active = rootNode instanceof ShadowRoot ? rootNode.activeElement : document.activeElement;
          if (active === target) return;
        }
        if (canReceiveFocus(scrollRef.current)) {
          scrollRef.current.focus({ preventScroll: true });
        }
      };

      // Uses the same inline-button visibility measurement as measureScrollState
      // (limitBottom above dock, Roll and Back off both in scroller), so a clipped
      // inline Roll is never focused on a short phone even if its own rect exists.
      const resolveCheckTarget = (): HTMLElement | null => {
        const scroller = scrollRef.current;
        const rollBtn = checkRollButtonRef.current;
        const dockTop =
          dockRef.current?.getBoundingClientRect().top ?? scroller?.getBoundingClientRect().bottom;
        let inlineButtonsVisible = false;
        if (scroller && rollBtn && !resolutionJobActive) {
          const sr = scroller.getBoundingClientRect();
          const limitBottom = Math.min(sr.bottom, dockTop ?? sr.bottom);
          const btnVisibleInScroller = (el: Element | null | undefined) => {
            if (!el || !canReceiveFocus(el as HTMLElement)) return false;
            const br = el.getBoundingClientRect();
            return br.height > 0 && br.top >= sr.top - 0.5 && br.bottom <= limitBottom + 0.5;
          };
          const backOffBtn = checkPanelRef.current?.querySelector('[data-testid="check-back-off"]');
          inlineButtonsVisible =
            btnVisibleInScroller(rollBtn) && (!backOffBtn || btnVisibleInScroller(backOffBtn));
        }
        const rootNode = scroller?.getRootNode();
        const slimRoll =
          rootNode instanceof ShadowRoot
            ? rootNode.querySelector<HTMLButtonElement>('[data-testid="slim-check-roll"]')
            : typeof document !== "undefined"
              ? document.querySelector<HTMLButtonElement>('[data-testid="slim-check-roll"]')
              : null;
        const slimAvailable = Boolean(
          slimRoll &&
          !slimRoll.disabled &&
          canReceiveFocus(slimRoll) &&
          slimRoll.getBoundingClientRect().top >= -0.5 &&
          slimRoll.getBoundingClientRect().bottom <= window.innerHeight + 0.5,
        );
        const choice = chooseCheckHintFocusTarget({
          inlineVisible: inlineButtonsVisible,
          slimAvailable,
        });
        if (choice === "slim" && slimRoll && canReceiveFocus(slimRoll)) return slimRoll;
        if (choice === "inline" && rollBtn && canReceiveFocus(rollBtn)) return rollBtn;
        return scrollRef.current;
      };

      if (isPhoneLayout) {
        // Never focus the composer textarea on a phone dismiss: focusing it
        // would pop the virtual keyboard. Use the Write strip (when tucked) or
        // the story scroller, and a visible Roll target for the check hint.
        const phoneTarget =
          id === "check"
            ? resolveCheckTarget()
            : canReceiveFocus(stripWriteRef.current)
              ? stripWriteRef.current
              : scrollRef.current;
        focusOrScroller(phoneTarget);
        return;
      }
      const fallback =
        id === "check"
          ? resolveCheckTarget()
          : id === "turn" || id === "ideas"
            ? textareaRef.current
            : id === "here"
              ? hereBarRef.current
              : null;
      focusOrScroller(fallback);
    });
  };

  // Captures the send-follow state from current scroll geometry through the
  // pure transition, exactly like a composer send: followed or not, the
  // arrival is marked ordinary so it never falls back to proximity framing.
  // Ordinary Say/Do Retry and Check again call this through
  // ordinarySendCaptureRef before PlayView starts the request.
  const captureOrdinarySend = useCallback(() => {
    const scroller = scrollRef.current;
    const canCapture = Boolean(scroller && isLiveView && campaignTab === "play");
    let distFromBottom = 0;
    let storyEndBottomPx: number | null = null;
    let scrollerClientHeight = 0;
    let scrollTop = 0;
    if (scroller) {
      const sr = scroller.getBoundingClientRect();
      const articles = scroller.querySelectorAll<HTMLElement>("article[data-turn-id]");
      const lastArticle = articles.length > 0 ? articles[articles.length - 1] : null;
      distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      storyEndBottomPx = lastArticle ? lastArticle.getBoundingClientRect().bottom - sr.top : null;
      scrollerClientHeight = scroller.clientHeight;
      scrollTop = scroller.scrollTop;
    }
    sendFollowRef.current = captureOrdinarySendFollow({
      state: sendFollowRef.current,
      canCapture,
      distFromBottom,
      storyEndBottomPx,
      scrollerClientHeight,
      scrollTop,
      inputSeq: scrollIntentRef.current.inputSeq,
    });
  }, [isLiveView, campaignTab]);

  // Expose the capture to PlayView for ordinary Say/Do Retry and Check again.
  useEffect(() => {
    if (!ordinarySendCaptureRef) return;
    ordinarySendCaptureRef.current = captureOrdinarySend;
    return () => {
      ordinarySendCaptureRef.current = null;
    };
  }, [ordinarySendCaptureRef, captureOrdinarySend]);

  const handleSendAction = () => {
    if (canSend && liveActionReady) {
      // Follow the send only at the real end or with the story end on screen,
      // so the waiting block appears in view; a player rereading above the end
      // is never moved.
      captureOrdinarySend();
      // The send commit hides dock hints (canWriteNow drops) and changes the
      // composer area, which resizes the story scroller and can clamp
      // scrollTop upward at the story end. Mark the layout guard now, before
      // the commit, so that clamp classifies as layout movement and cannot
      // cancel the follow we just captured. Real input still overrides it.
      scrollIntentRef.current = noteLayoutScrollGuard(scrollIntentRef.current, performance.now());
      retireHint("turn");
      // Sending lowers the phone bar to compact (the timer lives in the story,
      // not on the strip) and animates the change.
      if (isPhoneLayout) {
        phoneBarStateRef.current = phoneBarReduce({
          state: phoneBarStateRef.current,
          event: { kind: "send" },
        });
        phoneBarTextareaFocusedRef.current = false;
        layoutPhoneBar(true);
      }
      onSend();
    }
  };
  const handleResolveAction = (kind: "roll" | "back_off", checkId: string) => {
    retireHint("check");
    // A resolution supersedes any unconsumed ordinary-send state.
    clearSendFollowState();
    onResolve(kind, checkId);
  };
  // Rail Due line follows the same safe scene context Turn as masthead/dock so
  // an unread latest Turn's due records never surface before the Turn is read.
  const currentDueLine = isLiveView ? readerDueLine(sceneBarTurn) : null;
  const displayPageTurns =
    currentPage && isLiveView && isHeadInstantStaged && latestInstantHeadTurnId
      ? currentPage.turns.filter((entry) => entry.id !== latestInstantHeadTurnId)
      : (currentPage?.turns ?? []);
  const resolveDrawerTurn = (turnId: string): ReaderTurnView | undefined => {
    if (isLiveView && liveCurrentTurn && liveCurrentTurn.id === turnId) return liveCurrentTurn;
    return allTurns.find((entry) => entry.id === turnId);
  };
  const resolveSafeHereDrawerTurn = (turnId: string): ReaderTurnView | undefined => {
    const requested = resolveDrawerTurn(turnId);
    if (!latestLiveTurnHidden) return requested;
    if (requested) {
      const index = allTurns.findIndex((entry) => entry.id === requested.id);
      if (index >= 0 && chainReadFlags[index] === true) return requested;
    }
    return lastReadContextTurn ?? undefined;
  };

  // Lazy-loaded earlier reader chunks for Find only. Kept out of the stream's
  // `chunks` state so rail, currentPageIndex, and chapter/loaded exports keep
  // their existing meaning until a player actually opens an archived turn.
  const [archiveChunks, setArchiveChunks] = useState<ReaderPage[]>([]);
  const [archiveCursorState, setArchiveCursorState] = useState<string | null | undefined>(undefined);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState("");
  const [findResult, setFindResult] = useState<FindSearchResult>(EMPTY_FIND_RESULT);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const findCacheRef = useRef<ReturnType<typeof createFindTextCache> | null>(null);
  const [jumpError, setJumpError] = useState<string | null>(null);
  const lastSearchJumpRef = useRef<string | null>(null);
  const storySoFarInStack = drawerStack.some((entry) => entry.kind === "story-so-far");

  useEffect(() => {
    archiveEpochRef.current += 1;
    archiveAbortRef.current?.abort();
    archiveAbortRef.current = null;
    archiveLoadingRef.current = false;
    archiveChunksRef.current = [];
    archiveNextCursorRef.current = undefined;
    archiveAutoStartedRef.current = false;
    setArchiveChunks([]);
    setArchiveCursorState(undefined);
    setArchiveLoading(false);
    setArchiveError(null);
  }, [campaignId, headTurnId, historyEpoch]);

  const loadFindArchiveMore = useCallback(async (): Promise<void> => {
    if (archiveLoadingRef.current) return;
    const mainSnapshot = chunksRef.current.slice();
    const mainTailCursor = mainSnapshot[mainSnapshot.length - 1]?.before ?? null;
    let cursor: string | null =
      archiveNextCursorRef.current !== undefined ? archiveNextCursorRef.current : mainTailCursor;
    if (cursor === null) {
      setArchiveError(null);
      return;
    }
    const expectedTip = mainSnapshot[0]?.tipTurnId ?? headTurnId;
    const epoch = ++archiveEpochRef.current;
    archiveAbortRef.current?.abort();
    const controller = new AbortController();
    archiveAbortRef.current = controller;
    archiveLoadingRef.current = true;
    setArchiveLoading(true);
    setArchiveError(null);

    const seenIds = new Set<string>();
    for (const chunk of archiveChunksRef.current) {
      for (const turn of chunk.turns) seenIds.add(turn.id);
    }

    try {
      for (let guard = 0; guard < FIND_ARCHIVE_PAGE_BUDGET; guard += 1) {
        if (cursor === null) break;
        const requestCursor: string = cursor;
        archiveNextCursorRef.current = requestCursor;
        const params: { before: string; tipTurnId?: string } = { before: requestCursor };
        if (expectedTip) params.tipTurnId = expectedTip;
        const page = await getReader(campaignId, params, controller.signal);
        if (controller.signal.aborted || epoch !== archiveEpochRef.current) return;
        const validTip = expectedTip === null || page.tipTurnId === expectedTip;
        const advances = page.before !== requestCursor;
        const duplicate = page.turns.some((turn) => seenIds.has(turn.id));
        if (!validTip || !advances || duplicate) break;
        for (const turn of page.turns) seenIds.add(turn.id);
        const nextArchive = [...archiveChunksRef.current, page];
        archiveChunksRef.current = nextArchive;
        setArchiveChunks(nextArchive);
        cursor = page.before;
        archiveNextCursorRef.current = cursor;
        setArchiveCursorState(cursor);
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || epoch !== archiveEpochRef.current) return;
      setArchiveError(toMappedError(error).message);
    } finally {
      if (epoch === archiveEpochRef.current) {
        archiveLoadingRef.current = false;
        setArchiveLoading(false);
        if (archiveAbortRef.current === controller) archiveAbortRef.current = null;
      }
    }
  }, [campaignId, headTurnId]);

  useEffect(() => {
    if (!storySoFarInStack) {
      archiveAutoStartedRef.current = false;
      archiveEpochRef.current += 1;
      archiveAbortRef.current?.abort();
      archiveAbortRef.current = null;
      archiveLoadingRef.current = false;
      setArchiveLoading(false);
      setFindQuery((query) => (query === "" ? query : ""));
      setJumpError(null);
      return;
    }
    if (!isLiveView || archiveAutoStartedRef.current) return;
    archiveAutoStartedRef.current = true;
    void loadFindArchiveMore();
  }, [storySoFarInStack, isLiveView, loadFindArchiveMore]);

  const archiveCursorEffective =
    archiveCursorState !== undefined ? archiveCursorState : (chunks[chunks.length - 1]?.before ?? null);
  const findHasOlderUnloaded = isLiveView && archiveCursorEffective !== null;

  const findChainTurns = useMemo(() => {
    const archiveVisible = chunksWithSpeakerLabels(archiveChunks, speakerEnabled);
    const merged = flattenReaderChunks([...visibleChunks, ...archiveVisible]).map(
      (entry) => projectedSourceById.get(entry.id) ?? entry,
    );
    return merged.slice().sort((a, b) => a.storyPoint - b.storyPoint);
  }, [archiveChunks, projectedSourceById, speakerEnabled, visibleChunks]);

  const projectedDisplayPageTurns = useMemo(
    () => projectReaderTurns(displayPageTurns, projectedSourceById),
    [displayPageTurns, projectedSourceById],
  );
  // The live stream keeps the concealed instant Turn so its action and staged
  // card remain visible. Read/find surfaces above intentionally filter it out.
  const streamDisplayPageTurns = useMemo(
    () => projectReaderTurns(currentPage?.turns ?? [], projectedSourceById),
    [currentPage, projectedSourceById],
  );
  // Rail Places paths only include read Turns (no-spoiler tightening over r20).
  const readFlagByTurnId = useMemo(
    () => new Map(allTurns.map((turn, index) => [turn.id, chainReadFlags[index] === true] as const)),
    [allTurns, chainReadFlags],
  );
  const readPageTurnsForRail = useMemo(
    () => projectedDisplayPageTurns.filter((turn) => readFlagByTurnId.get(turn.id) === true),
    [projectedDisplayPageTurns, readFlagByTurnId],
  );

  const artEnabled = lookPrefs.art && campaignTab === "play";
  // Separate display Turn IDs from art-source Turn IDs. A correction-projected
  // row keeps base display ID but fetches art with the correction head ID and
  // aliases the result back to the display ID for lookups.
  const correctionArtBinding = useMemo(
    () =>
      correctionArtBindingFor({
        isLiveView,
        latestBaseTurn: latestReaderTurn,
        headKind: headTurnView?.kind ?? null,
        liveCurrentTurn,
      }),
    [isLiveView, latestReaderTurn, headTurnView, liveCurrentTurn],
  );
  const hereDrawerArtSource =
    currentDrawer?.kind === "here" ? resolveSafeHereDrawerTurn(currentDrawer.turnId) : undefined;
  const personDrawerArtSource =
    currentDrawer?.kind === "person"
      ? (projectedSourceById.get(currentDrawer.turnId) ?? resolveDrawerTurn(currentDrawer.turnId))
      : undefined;
  const hereDrawerUsesCorrectionProjection = Boolean(
    hereDrawerArtSource && liveCurrentTurn && hereDrawerArtSource === liveCurrentTurn,
  );
  const artPlan = useMemo(() => {
    const rows: { turnId: string; usesCorrectionProjection: boolean }[] = (currentPage?.turns ?? []).map(
      (turn) => ({
        turnId: turn.id,
        usesCorrectionProjection: correctionArtBinding?.projectedBaseTurnId === turn.id,
      }),
    );
    if (correctionArtBinding) {
      rows.push({
        turnId: correctionArtBinding.correctionHeadTurnId,
        usesCorrectionProjection: true,
      });
    }
    if (hereDrawerArtSource) {
      rows.push({
        turnId: hereDrawerArtSource.id,
        usesCorrectionProjection: hereDrawerArtSource === liveCurrentTurn,
      });
    }
    if (personDrawerArtSource) {
      rows.push({ turnId: personDrawerArtSource.id, usesCorrectionProjection: true });
    }
    return buildTurnArtPlan(rows, correctionArtBinding);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    currentPage,
    hereDrawerArtSource,
    hereDrawerUsesCorrectionProjection,
    personDrawerArtSource,
    correctionArtBinding,
    liveCurrentTurn,
    projectedSourceById,
    allTurns,
    isLiveView,
    latestLiveTurnHidden,
  ]);
  const fetchedArtBySource = useTurnArt(campaignId, artPlan.fetchTurnIds, artEnabled, detail.revision);
  const artByTurn = useMemo(
    () => aliasArtViewsToDisplayIds(artPlan.rows, fetchedArtBySource),
    [artPlan, fetchedArtBySource],
  );

  // --- Automatic painting (item 2, checkpoint C3b) ---------------------------
  // One campaign-scoped controller from the PlayView root survives every
  // internal subview; this view projects the reader state into its context and
  // renders its status at the existing Paint controls.
  const autoController = autoPaint.controller;
  const autoState = useAutoControllerState(autoController);

  // Exposure requires a positive reading-position identity on the latest reader
  // Turn: activeTurnId must be set and equal the latest Turn's id. An initial
  // null active Turn is not exposed. Overlays are not part of exposure — a Turn
  // arriving under a drawer or lightbox stays concealed because activeTurnId
  // remains on the older Turn until the player reaches it, and opening an
  // overlay mid-run does not retract an already-exposed head. See
  // autoHeadTurnForContext.
  const autoExposed =
    activeTurnId !== null && latestReaderTurn !== null && activeTurnId === latestReaderTurn.id;
  const autoHeadTurn = autoHeadTurnForContext({
    isLiveView,
    liveActionReady,
    exposed: autoExposed,
    isHeadInstantStaged,
    headTurn: headTurnView,
  });

  // The art view for the exact supplied head Turn id, with the correction-head
  // source discipline: a projected row fetches with the correction head id, and
  // the view counts only when its own turnId equals the head Turn id.
  const autoArtSourceTurnId =
    autoHeadTurn !== null
      ? artSourceTurnIdForRow({
          turnId: autoHeadTurn.id,
          usesCorrectionProjection: true,
          binding: correctionArtBinding,
        })
      : null;
  const autoArtView = autoArtViewForHeadTurn({
    headTurnId: autoHeadTurn?.id ?? null,
    artSourceTurnId: autoArtSourceTurnId,
    fetchedBySource: fetchedArtBySource,
  });

  const autoIsLivePlayPage = subview.kind === "play" && isLiveView;

  const autoContext = useMemo<AutoPaintContext>(
    () => ({
      campaignRevision: detail.revision,
      headTurn: autoHeadTurn,
      artView: autoArtView,
      campaign: {
        playerOwner: detail.campaign?.playerOwner ?? null,
        npcLinks: detail.campaign?.npcLinks ?? {},
        imageConnectionId: detail.campaign?.imageConnectionId ?? null,
      },
      artAuto: autoPaint.artAuto,
      lookArtShown: lookPrefs.art,
      engineCompatible: autoPaint.engineCompatible,
      portraitMode: autoPaint.portraitMode,
      // Every manual Paint dialog counts; the controller-owned review dialog
      // is controller state and never closes its own run gate.
      paintDialogOpen: paintTarget !== null,
      isLivePlayPage: autoIsLivePlayPage,
      reviewBeforeSend: autoPaint.reviewBeforeSend,
    }),
    [
      detail.revision,
      autoHeadTurn,
      autoArtView,
      detail.campaign,
      autoPaint.artAuto,
      lookPrefs.art,
      autoPaint.engineCompatible,
      autoPaint.portraitMode,
      paintTarget,
      autoIsLivePlayPage,
      autoPaint.reviewBeforeSend,
    ],
  );

  useEffect(() => {
    autoController.updateContext(autoContext);
  }, [autoController, autoContext]);

  // The controller-owned review dialog opens ONLY from the quiet status-line
  // action or the target's Paint control (openAutoReview below): the initial
  // ready state is the quiet target line alone, with no modal and no paid call.
  // The dialog view closes when the controller leaves ready review (confirm,
  // decline, retry) and when the view navigates away from the live play page;
  // the controller stays parked and the status line reopens it.
  useEffect(() => {
    if (autoState.phase !== "ready_review" && autoReviewOpen) setAutoReviewOpen(false);
  }, [autoState.phase, autoReviewOpen]);
  useEffect(() => {
    if (autoReviewOpen && !autoIsLivePlayPage) setAutoReviewOpen(false);
  }, [autoReviewOpen, autoIsLivePlayPage]);

  // The one shared path that opens the controller-owned review. The activating
  // element (quiet-line action or Paint control) is recorded for focus return
  // when the dialog closes.
  const openAutoReview = (trigger: HTMLElement | null) => {
    if (trigger !== null) lightboxTriggerRef.current = trigger;
    setLightboxView(null);
    setAutoReviewOpen(true);
  };

  // One generic announcement per completion, consumed once per seq, then a soft
  // refresh of the real Campaign/art state. The reading anchor and the current
  // art identity are captured first so a scene banner inserted above the
  // reading line can be compensated once the new art lands; the refresh never
  // reloads reader chunks, so read, scroll, and focus state survive.
  const lastAutoAnnouncementSeqRef = useRef(0);
  const autoScrollCompRef = useRef<
    (AutoScrollCompCapture & { scroller: HTMLElement; anchor: HTMLElement }) | null
  >(null);
  // Asset identities this completion installed; only those images fade in.
  const [autoFadeKeys, setAutoFadeKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  useEffect(() => {
    const announcement = autoState.lastAnnouncement;
    if (!announcement || announcement.seq <= lastAutoAnnouncementSeqRef.current) return;
    lastAutoAnnouncementSeqRef.current = announcement.seq;
    onAnnounce(announcement.message);
    const scroller = scrollRef.current;
    const anchorId = activeTurnId ?? latestReaderTurn?.id ?? null;
    const rootNode = scroller?.getRootNode();
    const anchor =
      scroller && anchorId !== null && (rootNode instanceof Document || rootNode instanceof ShadowRoot)
        ? rootNode.getElementById(turnDomId(anchorId))
        : null;
    if (scroller && anchor) {
      autoScrollCompRef.current = {
        scroller,
        anchor,
        beforeTop: anchor.getBoundingClientRect().top,
        beforeArtKey: autoArtViewAssetKey(autoArtView),
        beforeAssetIds: autoArtAssetIds(autoArtView),
        turnId: autoArtSourceTurnId,
      };
    }
    void onAutoPaintingSettled();
  }, [
    autoState.lastAnnouncement,
    onAnnounce,
    onAutoPaintingSettled,
    activeTurnId,
    latestReaderTurn,
    autoArtView,
    autoArtSourceTurnId,
  ]);

  // Compensate the reading-anchor shift once the captured completion's CHANGED
  // art view has landed and the laid-out anchor has been measured (a scene
  // banner inserted above the reading line shifts the anchor down). The capture
  // stays armed while the art view is unchanged — an old entry that already
  // exists never clears it. Every scroll is marked programmatic so the
  // phone-bar scroll-intent guard never reads it as a deliberate gesture, and
  // read marks are re-measured. This runs as a passive effect, matching the
  // Welcome back close compensation: the host React shim provides no
  // layout-effect hook.
  useEffect(() => {
    const comp = autoScrollCompRef.current;
    if (!comp) return;
    const decision = autoScrollCompDecision(comp, {
      anchorConnected: comp.anchor.isConnected,
      anchorTopNow: comp.anchor.getBoundingClientRect().top,
      currentTurnId: autoArtSourceTurnId,
      currentArtKey: autoArtViewAssetKey(autoArtView),
    });
    if (decision.status === "drop") {
      autoScrollCompRef.current = null;
      return;
    }
    if (decision.status === "wait") return;
    autoScrollCompRef.current = null;
    if (decision.deltaPx !== 0) {
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
      comp.scroller.scrollTop += decision.deltaPx;
      measureReadMarks();
    }
    // Completion insertion fade: only the asset identities this completion
    // installed fade in; every older image keeps its state on any refresh.
    const before = new Set(comp.beforeAssetIds);
    const inserted = autoArtAssetIds(autoArtView).filter((id) => !before.has(id));
    setAutoFadeKeys(new Set(inserted));
  });

  // Status line actions call the exact controller holds, fire-and-forget; they
  // may park at review. The activating element travels with the action so a
  // dialog opened from the line returns focus to it.
  const handleAutoStatusAction = (action: AutoStatusAction, trigger: HTMLElement) => {
    switch (action) {
      case "open-review":
        openAutoReview(trigger);
        break;
      case "retry":
        void autoController.retryFailedStep();
        break;
      case "save-held":
        void autoController.saveHeldPainting();
        break;
      case "resume":
        void autoController.resume();
        break;
    }
  };

  const handleAutoFadeDone = (key: string) => {
    setAutoFadeKeys((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  };

  // Reduced motion snaps the insertion (no fade class at all); the
  // stylesheet's reduced-motion rules back this up.
  const autoFadeKeysShown = reducedMotion ? null : autoFadeKeys;

  // Fade props for one portrait view: only the asset identities the last
  // completion installed fade, keyed by the portrait's first candidate URL.
  const autoPortraitFade = (view: { urls: readonly string[] } | undefined) => {
    const key = view?.urls[0] ?? null;
    return {
      insertedFade: key !== null && (autoFadeKeysShown?.has(key) ?? false),
      onInsertedFadeDone: key !== null ? () => handleAutoFadeDone(key) : undefined,
    };
  };

  const autoStatusForPerson = (personId: string) =>
    autoStatusLineFor(autoState, `person:${personId}`, handleAutoStatusAction);

  // The PaintDialog target for the controller-owned review dialog. In review
  // mode only the title and identity matter: no reserve, pool, or commit runs
  // from the dialog, and Confirm/Decline call the exact controller hold.
  const autoReviewTarget = ((): PaintDialogTarget | null => {
    const review = autoState.review;
    if (!review) return null;
    const target = review.target;
    if (target.kind === "place") {
      const location = autoHeadTurn?.stateAfter.scene.location ?? "this place";
      return {
        kind: "place",
        turnId: autoHeadTurn?.id ?? "",
        location,
        placeKey: autoHeadTurn !== null ? placeKeyForLocation(location) : "",
        hasCurrent: false,
      };
    }
    const statusName = autoState.targetStatuses[autoTargetKey(target)]?.personName ?? null;
    const npcName = autoHeadTurn?.stateAfter.npcs.find((npc) => npc.id === target.id)?.name ?? null;
    return {
      kind: "person",
      turnId: autoHeadTurn?.id ?? "",
      personId: target.id,
      label: target.id === PLAYER_REF ? playerName.trim() || "You" : (statusName ?? npcName ?? "this person"),
    };
  })();
  // Hour tone and the painting layer follow the look-boundary Turn at 55% of
  // the visible viewport (selectLookTurn); masthead, Here & Now and the dock
  // keep sceneBarTurn from the original activeTurnId reading line. Changes
  // settle so scrolling across a boundary does not flicker the palette;
  // initial load, jumps and reduced motion apply instantly.
  const lookTurn = useMemo(
    () =>
      selectLookTurn({
        isLiveView,
        instantStaged: isHeadInstantStaged,
        instantPreStagedTurn: preStagedTurn,
        readingLineTurn: lookBoundaryTurn,
        readingLineIsUnreadLatest: Boolean(
          latestLiveTurnHidden &&
          lookBoundaryTurn !== null &&
          latestReaderTurn !== null &&
          lookBoundaryTurn.id === latestReaderTurn.id,
        ),
        latestTurnId: isLiveView ? (latestReaderTurn?.id ?? null) : null,
        latestProjectedTurn:
          isLiveView && correctionArtBinding !== null && latestReaderTurn !== null
            ? (projectedSourceById.get(latestReaderTurn.id) ?? null)
            : null,
        sceneBarTurn,
      }),
    [
      isLiveView,
      isHeadInstantStaged,
      preStagedTurn,
      lookBoundaryTurn,
      latestLiveTurnHidden,
      latestReaderTurn,
      correctionArtBinding,
      projectedSourceById,
      sceneBarTurn,
    ],
  );
  const [appliedLookTurn, setAppliedLookTurn] = useState<ReaderTurnView | null>(lookTurn);
  const appliedLookTurnRef = useRef<ReaderTurnView | null>(appliedLookTurn);
  const lookInitialLoadRef = useRef(appliedLookTurn === null);
  // Instant semantics are independent for tone and painting: each effect
  // consumes its own ref so one effect clearing its flag cannot make the
  // other fade on an initial load or jump. Both refs are set together by the
  // appliedLookTurn effect below.
  const toneFadeInstantRef = useRef(true);
  const paintingFadeInstantRef = useRef(true);
  useEffect(() => {
    if (appliedLookTurnRef.current === lookTurn) return;
    const instant = lookTurnChangeAppliesInstantly({
      reducedMotion,
      isInitialLoad: lookInitialLoadRef.current,
      isAfterJump: Date.now() < lookInstantUntilRef.current,
    });
    toneFadeInstantRef.current = instant;
    paintingFadeInstantRef.current = instant;
    const apply = () => {
      appliedLookTurnRef.current = lookTurn;
      setAppliedLookTurn(lookTurn);
    };
    if (instant) {
      lookInitialLoadRef.current = false;
      apply();
      return;
    }
    const timer = window.setTimeout(apply, LOOK_TURN_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [lookTurn, reducedMotion]);
  const currentHourPart = appliedLookTurn?.scene.time.part ?? "evening";
  // Background art and its measured grade follow the look Turn: never a
  // concealed staged instant or an unread return Turn, and no painting keeps
  // the neutral palette.
  const ambientPlace = placeArtForSafeSceneTurn(artByTurn, appliedLookTurn);
  const [paintingMeasurement, setPaintingMeasurement] = useState<{
    assetId: string | null;
    url: string | null;
    grade: PaintingGrade | null;
  }>({ assetId: null, url: null, grade: null });
  useEffect(() => {
    let active = true;
    if (!lookPrefs.art || !ambientPlace) {
      setPaintingMeasurement({ assetId: null, url: null, grade: null });
      return () => {
        active = false;
      };
    }
    const assetId = ambientPlace.assetId;
    const url = ambientPlace.url;
    setPaintingMeasurement({ assetId, url, grade: null });
    void measurePaintingOnce(assetId, url).then((measured) => {
      if (active) setPaintingMeasurement({ assetId, url, grade: measured.grade });
    });
    return () => {
      active = false;
    };
  }, [ambientPlace?.assetId, ambientPlace?.url, lookPrefs.art]);
  const measuredGrade =
    ambientPlace &&
    paintingMeasurement.assetId === ambientPlace.assetId &&
    paintingMeasurement.url === ambientPlace.url
      ? paintingMeasurement.grade
      : null;
  const tone = useMemo(
    () =>
      deriveHourTone(resolvedTheme, currentHourPart, {
        grade: lookPrefs.art ? measuredGrade : null,
        paint: lookPrefs.art ? lookPrefs.paint : "off",
      }),
    [resolvedTheme, currentHourPart, measuredGrade, lookPrefs.art, lookPrefs.paint],
  );

  // Cross-fade state: tone vars interpolate via rAF; the painting cross-fades
  // across two coexisting layers with CSS opacity transitions. Both start from
  // the currently visible state when interrupted, never from an old endpoint.
  // Initial load, explicit jumps and reduced motion apply instantly.
  const playUiRef = useRef<HTMLDivElement | null>(null);
  const paintingLayerARef = useRef<HTMLDivElement | null>(null);
  const paintingLayerBRef = useRef<HTMLDivElement | null>(null);
  const appliedVarsRef = useRef<Record<string, string> | null>(null);
  const toneFadeRafRef = useRef<number>(0);
  const activePaintingLayerRef = useRef<"a" | "b">("a");
  const appliedPaintingUrlRef = useRef<string | null>(null);

  const targetPaintingStyle =
    tone.paintingLayer && ambientPlace && lookPrefs.art
      ? {
          backgroundImage: `url(${JSON.stringify(ambientPlace.url)})`,
          backgroundColor: tone.paintingLayer.bed,
          backgroundBlendMode: tone.paintingLayer.blend,
          filter: `brightness(${tone.paintingLayer.brightness}) saturate(${tone.paintingLayer.saturation}) blur(${tone.paintingLayer.blurPx}px)`,
          opacity: tone.paintingLayer.opacity,
          assetId: ambientPlace.assetId,
          url: ambientPlace.url,
        }
      : null;

  // Applies the tone vars to the .play-ui element. On mount and for instant
  // changes the target applies directly; otherwise a rAF loop interpolates
  // from the currently applied vars to the target over LOOK_FADE_MS.
  useEffect(() => {
    const el = playUiRef.current;
    if (!el) return;
    const targetVars = tone.vars;
    cancelAnimationFrame(toneFadeRafRef.current);
    const instant = toneFadeInstantRef.current || reducedMotion;
    if (instant) {
      for (const [key, value] of Object.entries(targetVars)) el.style.setProperty(key, value);
      appliedVarsRef.current = targetVars;
      toneFadeInstantRef.current = false;
      return;
    }
    const fromVars = appliedVarsRef.current ?? targetVars;
    const startedAt = performance.now();
    const tick = () => {
      const t = lookFadeProgress(startedAt, performance.now());
      const vars = interpolateToneVars(fromVars, targetVars, t);
      for (const [key, value] of Object.entries(vars)) el.style.setProperty(key, value);
      appliedVarsRef.current = vars;
      if (t < 1) {
        toneFadeRafRef.current = requestAnimationFrame(tick);
      } else {
        appliedVarsRef.current = targetVars;
      }
    };
    toneFadeRafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(toneFadeRafRef.current);
  }, [tone.vars, reducedMotion]);

  // Painting cross-fade across two coexisting layers. The incoming layer
  // carries the new painting and fades in while the outgoing layer fades out;
  // a neutral destination (no painting) fades the old painting out with
  // nothing fading in. CSS opacity transitions interpolate from the current
  // computed opacity on interruption. Reduced motion and instant changes snap.
  useEffect(() => {
    const targetUrl = targetPaintingStyle?.url ?? null;
    if (appliedPaintingUrlRef.current === targetUrl && targetUrl === null) return;
    const layerA = paintingLayerARef.current;
    const layerB = paintingLayerBRef.current;
    if (!layerA || !layerB) return;
    const instant = paintingFadeInstantRef.current || reducedMotion;
    const activeLayer = activePaintingLayerRef.current === "a" ? layerA : layerB;
    const inactiveLayer = activePaintingLayerRef.current === "a" ? layerB : layerA;

    const applyStyle = (layer: HTMLDivElement, style: typeof targetPaintingStyle) => {
      if (!style) return;
      layer.style.backgroundImage = style.backgroundImage;
      layer.style.backgroundColor = style.backgroundColor;
      layer.style.backgroundBlendMode = style.backgroundBlendMode;
      layer.style.filter = style.filter;
      layer.setAttribute("data-asset-id", style.assetId);
    };

    if (instant) {
      if (targetPaintingStyle) {
        applyStyle(activeLayer, targetPaintingStyle);
        activeLayer.style.opacity = String(targetPaintingStyle.opacity);
        inactiveLayer.style.opacity = "0";
        inactiveLayer.removeAttribute("data-asset-id");
      } else {
        activeLayer.style.opacity = "0";
        activeLayer.removeAttribute("data-asset-id");
        inactiveLayer.style.opacity = "0";
        inactiveLayer.removeAttribute("data-asset-id");
      }
      appliedPaintingUrlRef.current = targetUrl;
      paintingFadeInstantRef.current = false;
      return;
    }

    if (targetPaintingStyle) {
      // Cross-fade: the incoming layer gets the new painting and its target
      // opacity; the CSS transition on .bg-layer animates from the current
      // computed opacity (0 after the neutral path, or mid-fade on
      // interruption). The outgoing layer fades to 0. A neutral destination
      // fades the old painting out with nothing fading in.
      applyStyle(inactiveLayer, targetPaintingStyle);
      inactiveLayer.style.opacity = String(targetPaintingStyle.opacity);
      activeLayer.style.opacity = "0";
      activePaintingLayerRef.current = activePaintingLayerRef.current === "a" ? "b" : "a";
    } else {
      // Neutral destination: fade the old painting out, nothing fades in.
      activeLayer.style.opacity = "0";
      inactiveLayer.style.opacity = "0";
    }
    appliedPaintingUrlRef.current = targetUrl;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetPaintingStyle?.url, targetPaintingStyle?.opacity, reducedMotion]);

  const openPaintDialog = (target: PaintDialogTarget, trigger: HTMLElement) => {
    lightboxTriggerRef.current = trigger;
    setLightboxView(null);
    // Adopt a parked automatic review for the same target instead of opening a
    // competing manual reservation: the controller's exact job and prompt open
    // at the review step.
    const targetKey = target.kind === "place" ? `place:${target.placeKey}` : `person:${target.personId}`;
    const state = autoController.getState();
    if (state.phase === "ready_review" && state.review && autoTargetKey(state.review.target) === targetKey) {
      openAutoReview(trigger);
      return;
    }
    // No second modal stack: a manual dialog for another target closes the
    // controller-owned review view only. The controller stays parked at ready
    // review and the target's status line reopens it.
    setAutoReviewOpen(false);
    // Every explicit Paint trigger owns a fresh dialog/session target. The key
    // prevents a newly selected person or place from inheriting an old request.
    setPaintSession((value) => value + 1);
    setPaintTarget(target);
  };
  const refreshPaintingRevision = async (): Promise<number | null> => {
    const refreshed = await onRefreshCampaignDetail();
    return refreshed?.revision ?? null;
  };
  const paintingCommitted = async (
    _result: ArtCommitResult,
    meta: { usedFallback: boolean },
  ): Promise<void> => {
    setPaintTarget(null);
    try {
      await onRefreshCampaignDetail();
      // A successful manual painting clears a recorded stop server-side; re-read
      // art-auto so Campaign settings and the controller reconcile the clear
      // instead of showing a stale stop.
      await autoPaint.refreshArtAuto();
      onAnnounce(paintingSavedAnnouncement(meta.usedFallback));
    } catch {
      onAnnounce("Painting saved. Reload the campaign to refresh its art.");
    }
  };

  const drawerArtView = (turn: { id: string }, usesCorrectionProjection: boolean) => {
    const sourceId = artSourceTurnIdForRow({
      turnId: turn.id,
      usesCorrectionProjection,
      binding: correctionArtBinding,
    });
    return fetchedArtBySource[sourceId];
  };

  const openArtLightbox = (entry: PortraitLightboxRequest, trigger: HTMLButtonElement) => {
    if (!lookPrefs.art || entry.urls.length === 0) return;
    lightboxTriggerRef.current = trigger;
    // Person and prose lightboxes walk the figure-first candidates: the newest
    // whole figure, then a linked full-body sprite, then the face sources. The
    // trigger walked only the face suffix, so leading figure candidates are
    // never treated as failed just because the face startUrl sits later.
    const candidates = entry.figureUrls && entry.figureUrls.length > 0 ? entry.figureUrls : entry.urls;
    const initialFailedUrls = figureLightboxStartingFailedUrls({
      candidates,
      faceCandidates: entry.urls,
      startUrl: entry.startUrl ?? null,
      failedUrls: entry.failedUrls ?? null,
    });
    setLightboxView({
      key: entry.key,
      title: entry.title,
      location: entry.location,
      imageUrl: candidates[0]!,
      imageUrls: candidates,
      startUrl: null,
      failedUrls: [],
      initialFailedUrls,
      alt: entry.alt,
      figure: entry.figure,
    });
  };

  const onOpenSceneArt = (place: ArtPlaceView, location: string, trigger: HTMLButtonElement) => {
    openArtLightbox(
      {
        key: `place:${place.assetId}`,
        title: location,
        location,
        alt: `Scene painting of ${location}`,
        urls: [place.url],
        figure: false,
      },
      trigger,
    );
  };

  const lastReadIndex = useMemo(() => lastReadIndexOnChain(allTurns, readMark), [allTurns, readMark]);
  const canOpenWelcomeBack = latestReaderTurn !== null && lastReadIndex >= 0 && !isHeadInstantStaged;

  const findPool = useMemo(
    () =>
      buildFindPool({
        chainTurns: findChainTurns,
        pageTurns: projectedDisplayPageTurns,
        readMark,
        isLiveView,
      }),
    [projectedDisplayPageTurns, findChainTurns, isLiveView, readMark],
  );

  useEffect(() => {
    if (findQuery.trim().length === 0) {
      setFindResult(EMPTY_FIND_RESULT);
      return;
    }
    const timer = window.setTimeout(() => {
      const cache = findCacheRef.current ?? createFindTextCache();
      findCacheRef.current = cache;
      setFindResult(searchFindPool(findPool, findQuery, { cache }));
    }, FIND_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [findQuery, findPool]);

  const findTokens = useMemo(() => findTokensFor(findQuery), [findQuery]);
  const storySoFarActive = currentDrawer?.kind === "story-so-far";
  useEffect(() => {
    if (!storySoFarActive || findQuery.trim().length === 0) return;
    const timer = window.setTimeout(() => {
      onAnnounce(
        findResult.totalMatches > 0
          ? `${findResult.totalMatches} ${findResult.totalMatches === 1 ? "match" : "matches"} in Story so far.`
          : "No matches in what you have reached.",
      );
    }, FIND_ANNOUNCE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [storySoFarActive, findQuery, findResult, onAnnounce]);

  // Focus Find on drawer open (and when returning from a person panel on the
  // stack), unless the player has already focused another control in it.
  useEffect(() => {
    if (!storySoFarActive) return;
    const timer = window.setTimeout(() => {
      const input = findInputRef.current;
      const drawerNode = drawerNodeRef.current;
      if (!input || !drawerNode) return;
      const root = drawerNode.getRootNode();
      const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
      if (
        active &&
        active !== input &&
        drawerNode.contains(active) &&
        !(active instanceof HTMLElement && active.dataset.testid === "drawer-close")
      ) {
        return;
      }
      input.focus({ preventScroll: true });
      try {
        input.setSelectionRange(input.value.length, input.value.length);
      } catch {
        // Selection is optional on text inputs.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [storySoFarActive, drawerStack.length]);

  const clearFindFilter = useCallback(() => {
    setFindQuery("");
    findInputRef.current?.focus({ preventScroll: true });
    onAnnounce("Filter cleared.");
  }, [onAnnounce]);

  const handleStorySoFarEscape = useCallback((): boolean => {
    const input = findInputRef.current;
    if (input && findQuery.length > 0) {
      const root = input.getRootNode();
      const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
      if (active === input) {
        setFindQuery("");
        input.focus({ preventScroll: true });
        onAnnounce("Filter cleared.");
        return true;
      }
    }
    return false;
  }, [findQuery, onAnnounce]);

  const openStorySoFar = useCallback(
    (trigger: HTMLButtonElement) => {
      retireHint("records");
      measureReadMarks();
      setFindQuery("");
      setJumpError(null);
      openDrawer({ kind: "story-so-far" }, trigger);
    },
    [measureReadMarks, retireHint],
  );

  const runJumpToTurnFromDrawer = async (turnId: string): Promise<void> => {
    lastSearchJumpRef.current = turnId;
    setJumpError(null);
    const loadedNow = allTurns.some((entry) => entry.id === turnId);
    if (!loadedNow) {
      jumpAbortRef.current?.abort();
      const controller = new AbortController();
      jumpAbortRef.current = controller;
      try {
        for (let guard = 0; guard < FIND_ARCHIVE_PAGE_BUDGET; guard += 1) {
          const current = chunksRef.current;
          if (flattenReaderChunks(current).some((entry) => entry.id === turnId)) break;
          const cursor = current[current.length - 1]?.before ?? null;
          if (cursor === null) break;
          const expectedTip = current[0]?.tipTurnId ?? null;
          const params: { before: string; tipTurnId?: string } = { before: cursor };
          if (expectedTip !== null) params.tipTurnId = expectedTip;
          const page = await getReader(campaignId, params, controller.signal);
          if (controller.signal.aborted) return;
          if (!canAppendEarlierChunk(current, page, cursor, expectedTip) || page.before === cursor) {
            break;
          }
          const next = [...current, page];
          chunksRef.current = next;
          setChunks(next);
        }
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setJumpError(toMappedError(error).message);
        return;
      } finally {
        if (jumpAbortRef.current === controller) jumpAbortRef.current = null;
      }
      if (!flattenReaderChunks(chunksRef.current).some((entry) => entry.id === turnId)) {
        setJumpError("That turn is not on this line's loaded chain. Choose another passage.");
        return;
      }
    }

    const fullChain = flattenReaderChunks(chunksRef.current);
    const target = fullChain.find((entry) => entry.id === turnId);
    setDrawerStack([]);
    if (target) {
      const ref = turnChapterRef(target);
      const key = `${ref.story}:${ref.chapter}`;
      const targetPage = pages.find((page) => page.key === key) ?? null;
      const mainPages = buildChapterPages(chunksRef.current);
      const resolvedPage = mainPages.find((page) => page.key === key) ?? targetPage;
      const liveKey = mainPages[mainPages.length - 1]?.key ?? null;
      if (resolvedPage && resolvedPage.key !== liveKey) setSelectedPageKey(resolvedPage.key);
      else setSelectedPageKey(null);
    }
    setTimeout(() => jumpToTurnOnScreen(turnId, true), 60);
  };

  const onSelectFindItem = (item: FindItem, trigger: HTMLButtonElement) => {
    setJumpError(null);
    if (item.action.kind === "person") {
      openDrawer({ kind: "person", turnId: item.action.turnId, personId: item.action.personId }, trigger);
      return;
    }
    void runJumpToTurnFromDrawer(item.action.turnId);
  };

  // Previously fold data on an earlier chapter page: read recaps from the
  // previous loaded chapter only, never later or unread recaps.
  const previousChapterSummary = useMemo(() => {
    if (isLiveView || currentPageIndex <= 0) return null;
    const prevPage = pages[currentPageIndex - 1] ?? null;
    if (!prevPage) return null;
    const readIdSet = new Set<string>();
    allTurns.forEach((turn, index) => {
      if (chainReadFlags[index]) readIdSet.add(turn.id);
    });
    const recaps = prevPage.turns
      .filter((turn) => readIdSet.has(turn.id))
      .slice(-5)
      .map((turn) => ({
        turnId: turn.id,
        meta: `${timeLabel(turn.scene.time)} · ${turn.scene.location}`,
        recap: turn.recap,
      }));
    return {
      pageKey: prevPage.key,
      chapterNumber: prevPage.chapter,
      title: chapterCombinedTitle(prevPage.story, prevPage.chapter),
      recaps,
    };
  }, [allTurns, chainReadFlags, currentPageIndex, isLiveView, pages]);

  // Welcome back conditions, persistence, framing, and actions.
  const composerCanWrite =
    !composerLocked && liveActionReady && pendingCheck === null && !isHeadInstantStaged;

  const markReturnDismissed = useCallback(() => {
    const dismissId = headTurnId ?? latestReaderTurn?.id ?? null;
    const visit = readVisitStateForCampaign(campaignId);
    writeVisitStateForCampaign(campaignId, {
      ...visit,
      dismissedHeadTurnId: dismissId,
      sessionToken: getSessionToken(),
    });
  }, [campaignId, headTurnId, latestReaderTurn?.id]);

  useEffect(() => {
    if (returnAutoEvalRef.current) return;
    // Wait until mount-time request replay / head check settles so leaving
    // during writing and returning never latches on a transient busy flag.
    if (
      turnJobActive ||
      resolutionJobActive ||
      sending ||
      playChecking ||
      !liveActionReady ||
      readerLoading ||
      campaignTab !== "play" ||
      !isLiveView ||
      allTurns.length === 0
    ) {
      return;
    }
    returnAutoEvalRef.current = true;

    const now = Date.now();
    const visit = readVisitStateForCampaign(campaignId);
    const sessionToken = getSessionToken();
    const browserRestart =
      visit.lastVisitAt !== null && (visit.sessionToken === null || visit.sessionToken !== sessionToken);
    writeVisitStateForCampaign(campaignId, {
      lastVisitAt: now,
      dismissedHeadTurnId: visit.dismissedHeadTurnId,
      sessionToken,
    });

    const arrivalMark = arrivalReadMarkRef.current;
    const lastReadIdx = lastReadIndexOnChain(allTurns, arrivalMark);
    const lastReadTurnId = lastReadIdx >= 0 ? (allTurns[lastReadIdx]?.id ?? null) : null;
    const savedDraft = readComposerDraftForSlot(campaignId, activeLineId, headTurnId);
    const hasDraftAtHead = Boolean(savedDraft && savedDraft.text.trim().length > 0);
    const eligible = shouldShowWelcomeBack({
      freshMount: true,
      isLiveView,
      campaignTabPlay: true,
      jobActive: turnJobActive || resolutionJobActive || sending || playChecking,
      pendingCheckPresent: pendingCheck !== null,
      instantStaged: isHeadInstantStaged,
      headTurnId,
      latestTurnId: latestReaderTurn?.id ?? null,
      lastReadTurnId,
      dismissedHeadTurnId: visit.dismissedHeadTurnId,
      nowMs: now,
      lastVisitAt: visit.lastVisitAt,
      browserRestart,
      hasDraftAtHead,
    });
    if (!eligible) return;
    const model = buildWelcomeBackModel({
      chainTurns: projectedSourceTurns,
      readMark: arrivalMark,
      activeLineName,
      composer,
      composerCanWrite,
    });
    if (!model) return;
    returnFramedModelRef.current = null;
    setReturnModel(model);
    setReturnOpen(true);
    onAnnounce("Welcome back card open.");
  }, [
    activeLineId,
    activeLineName,
    allTurns,
    campaignId,
    campaignTab,
    composer,
    composerCanWrite,
    headTurnId,
    isHeadInstantStaged,
    isLiveView,
    latestReaderTurn?.id,
    liveActionReady,
    onAnnounce,
    pendingCheck,
    playChecking,
    projectedSourceTurns,
    readerLoading,
    resolutionJobActive,
    sending,
    setReturnOpen,
    turnJobActive,
  ]);

  // Keep lastVisitAt fresh during active play so continuous play never looks
  // like a long absence. Page hide records the real leave time.
  useEffect(() => {
    const touchVisit = () => {
      const visit = readVisitStateForCampaign(campaignId);
      writeVisitStateForCampaign(campaignId, {
        ...visit,
        lastVisitAt: Date.now(),
        sessionToken: getSessionToken(),
      });
    };
    const interval = window.setInterval(touchVisit, VISIT_HEARTBEAT_MS);
    window.addEventListener("pagehide", touchVisit);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", touchVisit);
    };
  }, [campaignId]);

  // Frame the open card (r20 frameReturnCardInitial): card top 14px under the
  // scroller top, focus on the primary button without a second scroll jump.
  useEffect(() => {
    if (!returnCardOpen || !returnModel) return;
    if (returnFramedModelRef.current === returnModel) return;
    returnFramedModelRef.current = returnModel;
    const raf = requestAnimationFrame(() => {
      const card = returnCardRef.current;
      const scroller = scrollRef.current;
      if (!card || !scroller) return;
      const sr = scroller.getBoundingClientRect();
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const top = Math.max(
        0,
        Math.min(maxTop, scroller.scrollTop + (card.getBoundingClientRect().top - sr.top) - 14),
      );
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
      scroller.scrollTop = top;
      returnPrimaryBtnRef.current?.focus({ preventScroll: true });
      measureReadMarks();
    });
    return () => cancelAnimationFrame(raf);
  }, [measureReadMarks, returnCardOpen, returnModel]);

  useEffect(() => {
    const comp = returnScrollCompRef.current;
    if (!comp) return;
    returnScrollCompRef.current = null;
    if (comp.nextEl.isConnected) {
      const after = comp.nextEl.getBoundingClientRect().top;
      scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now());
      comp.scroller.scrollTop += after - comp.beforeTop;
    }
    comp.scroller.focus({ preventScroll: true });
    measureReadMarks();
  }, [measureReadMarks, returnCardOpen]);

  const closeReturnCardKeepPlace = useCallback(() => {
    const card = returnCardRef.current;
    const scroller = scrollRef.current;
    if (card && scroller && card.nextElementSibling) {
      returnScrollCompRef.current = {
        scroller,
        nextEl: card.nextElementSibling,
        beforeTop: card.nextElementSibling.getBoundingClientRect().top,
      };
    }
    markReturnDismissed();
    setReturnModel(null);
    setReturnOpen(false);
    onAnnounce("Welcome back card closed.");
  }, [markReturnDismissed, onAnnounce, setReturnOpen]);

  useEffect(() => {
    if (!returnCardOpen || drawerOpen || lightboxOpen || paintOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const root = scrollRef.current?.getRootNode();
      const hostNode = root instanceof ShadowRoot ? root.host : null;
      if (!escapeEventTargetsHost(event, hostNode)) return;
      event.preventDefault();
      event.stopPropagation();
      closeReturnCardKeepPlace();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [closeReturnCardKeepPlace, drawerOpen, lightboxOpen, paintOpen, returnCardOpen]);

  const runReturnAction = (act: "resume" | "draft" | "read-last" | "jump", turnId?: string) => {
    markReturnDismissed();
    setReturnModel(null);
    setReturnOpen(false);

    if (act === "resume") {
      if (!isLiveView) setSelectedPageKey(null);
      onAnnounce("Back at the latest turn.");
      requestAnimationFrame(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
          smooth: !reducedMotion,
        });
        scroller.scrollTo({
          top: scroller.scrollHeight,
          behavior: reducedMotion ? "auto" : "smooth",
        });
        window.setTimeout(
          () => {
            measureReadMarks();
            const ta = textareaRef.current;
            if (!isPhoneLayout && ta && !ta.disabled) ta.focus({ preventScroll: true });
            else scrollRef.current?.focus({ preventScroll: true });
          },
          reducedMotion ? 40 : 220,
        );
      });
      return;
    }

    if (act === "draft") {
      // Touch: open the bar to p=1 and focus the Say/Do group, never the
      // textarea (no keyboard). Desktop keeps the existing textarea focus.
      if (isPhoneLayout && isTouch) {
        pinPhoneBarOpen();
      }
      if (!isLiveView) setSelectedPageKey(null);
      onAnnounce("Draft in the box. Nothing has been sent.");
      requestAnimationFrame(() => {
        const scroller = scrollRef.current;
        if (scroller) {
          scrollIntentRef.current = noteProgrammaticScroll(scrollIntentRef.current, performance.now(), {
            smooth: !reducedMotion,
          });
          scroller.scrollTo({
            top: scroller.scrollHeight,
            behavior: reducedMotion ? "auto" : "smooth",
          });
        }
        window.setTimeout(() => {
          if (isPhoneLayout && isTouch) {
            intentGroupRef.current?.focus({ preventScroll: true });
            return;
          }
          const ta = textareaRef.current;
          if (ta && !ta.disabled) {
            ta.focus({ preventScroll: true });
            try {
              ta.setSelectionRange(ta.value.length, ta.value.length);
            } catch {
              // Selection is optional on textareas.
            }
          }
        }, 60);
      });
      return;
    }

    if (act === "read-last") {
      const last = latestReaderTurn;
      if (!last) return;
      setSelectedPageKey(null);
      setTimeout(() => jumpToTurnOnScreen(last.id, true), 60);
      return;
    }

    if (act === "jump" && turnId) {
      const target = allTurns.find((entry) => entry.id === turnId);
      if (target) {
        const ref = turnChapterRef(target);
        const key = `${ref.story}:${ref.chapter}`;
        if (livePage && key !== livePage.key) setSelectedPageKey(key);
        else setSelectedPageKey(null);
      }
      setTimeout(() => jumpToTurnOnScreen(turnId, true), 60);
    }
  };

  const openWelcomeBackFromDrawer = useCallback(() => {
    const model = buildWelcomeBackModel({
      chainTurns: projectedSourceTurns,
      readMark: readMarkRef.current,
      activeLineName,
      composer,
      composerCanWrite,
    });
    if (!model) {
      onAnnounce("Read a turn first to see context here.");
      return;
    }
    closeDrawer();
    if (!isLiveView) setSelectedPageKey(null);
    returnFramedModelRef.current = null;
    setReturnModel(model);
    setReturnOpen(true);
    onAnnounce("Welcome back card open.");
  }, [
    activeLineName,
    projectedSourceTurns,
    closeDrawer,
    composer,
    composerCanWrite,
    isLiveView,
    onAnnounce,
    setReturnOpen,
  ]);

  const runCopyTurn = async (turn: ReaderTurnView) => {
    const ok = await copyTextToClipboard(turnPlainText(turn, allTurns));
    onAnnounce(ok ? "Turn copied." : "Could not copy automatically. Select the text to copy it.");
  };

  const runCopyChapter = async () => {
    if (!currentPage) return;
    const ok = await copyTextToClipboard(chapterMarkdown(currentPage, allTurns));
    onAnnounce(ok ? "Chapter Markdown copied." : "Could not copy automatically.");
  };

  const runDownloadChapter = () => {
    if (!currentPage) return;
    const name = `${slugForFile(campaignTitle)}-story-${currentPage.story}-chapter-${currentPage.chapter}.md`;
    downloadMarkdownFile(name, `${chapterMarkdown(currentPage, allTurns)}\n`);
    onAnnounce(`Saved ${name}.`);
  };

  const runDownloadLoaded = () => {
    const upto = pages.slice(0, currentPageIndex + 1);
    const name = `${slugForFile(campaignTitle)}-loaded-story.md`;
    downloadMarkdownFile(name, pagesMarkdown(upto, allTurns));
    onAnnounce(`Saved ${name}.`);
  };

  const backToLive = () => {
    if (livePage) selectPage(livePage.key, true);
  };

  const onJumpPlaceFromDrawer = (turnId: string, trigger: HTMLButtonElement | null) => {
    handleJumpTurn(turnId, trigger);
  };

  const renderAfterParagraph = (turn: ReaderTurnView, paragraphIndex: number): ReactNode => {
    const positions = turn.introductions.filter((pos) => pos.paragraphIndex === paragraphIndex);
    if (positions.length === 0) return null;
    return (
      <div className="presence-line" data-turn-id={turn.id}>
        <span className="presence-label">
          {positions.some((pos) => pos.kind === "introduced") ? "Introduced" : "Arrives"}
        </span>
        {positions.map((pos, index) => {
          const herePerson = turn.hereNow.people.find((person) => person.id === pos.npcId);
          const chipAction = presenceChipAction({
            known: pos.known,
            listedInHereNow: herePerson !== undefined,
          });
          const portraitView =
            artEnabled && herePerson?.known ? artByTurn[turn.id]?.portraits?.[pos.npcId] : undefined;
          const portraitUrls = portraitView?.urls ?? null;
          const portrait =
            portraitUrls && portraitUrls.length > 0 ? (
              <SpeakerPortrait
                urls={portraitUrls}
                alt=""
                faceFraming={portraitView?.faceFraming ?? null}
                {...autoPortraitFade(portraitView)}
              />
            ) : null;
          if (chipAction === "static") {
            return (
              <span className="presence-chip presence-static" key={`${pos.kind}:${pos.npcId}:${index}`}>
                {portrait}
                <span className="presence-name">{pos.label}</span>
              </span>
            );
          }
          return (
            <button
              type="button"
              className="presence-chip"
              key={`${pos.kind}:${pos.npcId}:${index}`}
              aria-haspopup={chipAction === "person" ? "dialog" : undefined}
              onClick={(event) => {
                if (chipAction === "person") {
                  openPersonFromHere(turn.id, pos.npcId, event.currentTarget);
                } else {
                  // A known person absent from this Turn's Here & Now: the
                  // person drawer reads its known state from Here & Now, so
                  // the chip opens the Records People entry instead.
                  handleSubviewChange({ kind: "records", section: "people" });
                }
              }}
            >
              {portrait}
              <span className="presence-name">{pos.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const renderTurn = (turn: ReaderTurnView, index: number) => {
    const isHeadTurn = Boolean(isLiveView && latestReaderTurn && turn.id === latestReaderTurn.id);
    const stagedInstant = Boolean(isHeadTurn && isHeadInstantStaged && turn.check !== null);
    const useInteractiveSpeaker =
      speakerEnabled &&
      isHeadTurn &&
      headTurnView !== null &&
      turn.id === headTurnView.id &&
      headTurnView.kind !== "correction";
    const speakerFaceQuotes =
      !artEnabled || stagedInstant
        ? []
        : useInteractiveSpeaker && speakerProseLabels
          ? speakerProseLabels.quotes
          : speakerEnabled
            ? turn.speakerLabels
            : [];
    const speakerFaceResolutions =
      speakerFaceQuotes.length > 0
        ? speakerFaceResolutionsByQuote(
            speakerFaceQuotes,
            turn.hereNow.people,
            artByTurn[turn.id]?.portraits,
            artEnabled,
          )
        : null;
    const previous = index > 0 ? currentPage?.turns[index - 1] : undefined;
    const showSceneHead = index === 0 || !previous || previous.scene.location !== turn.scene.location;
    const time = timeLabel(turn.scene.time);
    const bm = bookmarkFlagFor(bookmarks, turn.id, {
      marked: turn.bookmarked,
      bookmarkRevision: turn.bookmarkRevision,
    });
    const forkCount = forkLineCountAt(progressLines, turn.id);
    const articleAriaTime = stagedInstant && preStagedTurn ? timeLabel(preStagedTurn.scene.time) : time;
    const articleAriaLocation =
      stagedInstant && preStagedTurn ? preStagedTurn.scene.location : turn.scene.location;

    return (
      <Fragment key={turn.id}>
        {isLiveView && isHeadTurn && returnCardOpen && returnModel && !isHeadInstantStaged ? (
          <WelcomeBackCard
            model={returnModel}
            cardRef={returnCardRef}
            primaryButtonRef={returnPrimaryBtnRef}
            onClose={closeReturnCardKeepPlace}
            onResume={() => runReturnAction("resume")}
            onContinueDraft={() => runReturnAction("draft")}
            onReadLast={() => runReturnAction("read-last")}
            onJumpRecap={(turnId) => runReturnAction("jump", turnId)}
            onOpenPerson={(personId, trigger) =>
              openDrawer({ kind: "person", turnId: returnModel.anchorTurnId, personId }, trigger)
            }
          />
        ) : null}
        {showSceneHead && !stagedInstant ? (
          <SceneHeadingView
            turn={turn}
            onOpenHereThen={openHereThen}
            artEnabled={artEnabled}
            place={artEnabled ? (artByTurn[turn.id]?.place ?? null) : null}
            onOpenSceneArt={(place, trigger) => onOpenSceneArt(place, turn.scene.location, trigger)}
            autoFadeKeys={autoFadeKeysShown}
            onAutoFadeDone={handleAutoFadeDone}
            onPaintPlace={(trigger) =>
              openPaintDialog(
                {
                  kind: "place",
                  turnId: artSourceTurnIdForRow({
                    turnId: turn.id,
                    usesCorrectionProjection: correctionArtBinding?.projectedBaseTurnId === turn.id,
                    binding: correctionArtBinding,
                  }),
                  location: turn.scene.location,
                  placeKey: artByTurn[turn.id]?.placeKey ?? placeKeyForLocation(turn.scene.location),
                  hasCurrent: Boolean(artByTurn[turn.id]?.place),
                },
                trigger,
              )
            }
            autoStatus={
              isLiveView
                ? autoStatusLineFor(
                    autoState,
                    `place:${artByTurn[turn.id]?.placeKey ?? placeKeyForLocation(turn.scene.location)}`,
                    handleAutoStatusAction,
                  )
                : null
            }
          />
        ) : null}
        <article
          className={`turn${isHeadTurn ? " is-current" : ""}`}
          id={turnDomId(turn.id)}
          data-turn-id={turn.id}
          tabIndex={-1}
          aria-label={`${articleAriaTime}, ${articleAriaLocation}`}
        >
          <div className="turn-main">
            <div className={`turn-meta${turn.kind === "roll" ? " is-roll" : ""}`}>
              <span className="turn-label">
                {turnMetaKindLabel(turn)}
                <button
                  type="button"
                  className="ti-btn ti-mark"
                  aria-pressed={bm.marked}
                  aria-label="Mark this moment"
                  title="Mark this moment"
                  data-testid="turn-bookmark"
                  data-turn-id={turn.id}
                  disabled={bookmarkBusyIds.has(turn.id)}
                  onClick={() => void runBookmarkToggle(turn.id)}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4.5 2h7v12L8 11.2 4.5 14z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="ti-btn"
                  aria-label="Copy turn as text"
                  title="Copy turn as text"
                  data-testid={isHeadTurn ? "copy-turn-button" : undefined}
                  onClick={() => void runCopyTurn(turn)}
                >
                  <CopyIcon />
                </button>
              </span>
              {!stagedInstant ? (
                <span className="turn-meta-right">
                  <button
                    type="button"
                    className="then-link"
                    aria-haspopup="dialog"
                    aria-label={`${time}: Here and Now as it was at this turn`}
                    title="Here & Now as it was then"
                    data-testid={isHeadTurn ? "turn-time-then-link" : undefined}
                    onClick={(event) => openHereThen(turn.id, event.currentTarget)}
                  >
                    {time}
                  </button>
                  {forkCount > 0 ? (
                    <span className="turn-fork-wrap">
                      <span className="turn-meta-sep" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        className="turn-fork"
                        aria-haspopup="dialog"
                        title="Open Story lines"
                        data-testid="turn-fork-note"
                        onClick={(event) => openLinesDrawer(event.currentTarget)}
                      >
                        {forkCount + 1} lines from this turn
                      </button>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>

            {bookmarkErrors[turn.id] ? (
              <p className="bookmark-error" role="alert" data-testid="bookmark-error">
                {bookmarkErrors[turn.id]}
              </p>
            ) : null}

            {turn.kind === "roll" ? (
              <RollResultBand
                turn={turn}
                allTurns={allTurns}
                testIdPrefix={isHeadTurn ? "roll" : undefined}
              />
            ) : turn.action ? (
              <>
                {turn.action.kind === "say" ? (
                  <>
                    <p className="say-line">
                      <span className="say-k">You said</span>{" "}
                      <span className="say-text" data-testid={isHeadTurn ? "turn-say" : undefined}>
                        {playerSayLine(turn)}
                      </span>
                      <RollStamp turn={turn} allTurns={allTurns} />
                    </p>
                    {!stagedInstant && playerSayDialogueLine(turn) !== null ? (
                      <div
                        className="voice"
                        data-sp="you"
                        data-testid={isHeadTurn ? "turn-say-dialogue" : undefined}
                      >
                        <SpeakerFace
                          urls={artEnabled ? (artByTurn[turn.id]?.portraits?.player?.urls ?? null) : null}
                          faceFraming={
                            artEnabled ? (artByTurn[turn.id]?.portraits?.player?.faceFraming ?? null) : null
                          }
                          interactive={isLiveView && artEnabled}
                          personName="You"
                          onOpen={
                            isLiveView && artEnabled
                              ? (trigger, shown) => {
                                  const portrait = artByTurn[turn.id]?.portraits?.player;
                                  openArtLightbox(
                                    {
                                      key: `say-dialogue:${turn.id}:player`,
                                      title: "You",
                                      location: turn.scene.location,
                                      alt: "Your portrait",
                                      urls: [...(portrait?.urls ?? [])],
                                      figureUrls: [...(portrait?.figureUrls ?? portrait?.urls ?? [])],
                                      startUrl: shown.url,
                                      failedUrls: shown.failed,
                                      figure: true,
                                    },
                                    trigger,
                                  );
                                }
                              : undefined
                          }
                        />
                        <span className="speaker">You</span>
                        <p>
                          <span className="q">{playerSayDialogueLine(turn)}</span>
                        </p>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="do-line">
                    <span data-testid={isHeadTurn ? "turn-action" : undefined}>
                      <span className="do-k">You did</span>{" "}
                      <span className="do-text">{turn.action.text}</span>
                    </span>
                    <RollStamp turn={turn} allTurns={allTurns} />
                  </p>
                )}
                {stagedInstant && turn.check ? (
                  <StagedInstantCheckCard
                    check={turn.check}
                    rolling={instantRollingTurnId === turn.id}
                    reducedMotion={reducedMotion}
                    canResolve={liveActionReady}
                    onRoll={() => onStagedInstantRoll(turn.id)}
                  />
                ) : turn.roll ? (
                  <RollResultBand
                    turn={turn}
                    allTurns={allTurns}
                    testIdPrefix={isHeadTurn ? "roll" : undefined}
                  />
                ) : null}
              </>
            ) : null}

            {turn.kind === "back_off" && turn.backOff ? (
              <div
                className="backoff-note"
                data-testid={isHeadTurn ? "back-off-result" : undefined}
                tabIndex={-1}
              >
                <span className="backoff-k">Backed off</span>
                <p>You withdrew from the check. No dice were revealed.</p>
                {turn.check?.onBackOff ? (
                  <p className="backoff-sub">Backing off: {turn.check.onBackOff}</p>
                ) : null}
              </div>
            ) : null}

            {!stagedInstant && turn.prose.trim().length > 0 ? (
              <div className="prose">
                <StoryProse
                  prose={turn.prose}
                  testId={isHeadTurn ? "story" : undefined}
                  colorQuotes
                  speakerLabels={useInteractiveSpeaker ? speakerProseLabels : null}
                  staticLabels={
                    !useInteractiveSpeaker && turn.speakerLabels.length > 0 ? turn.speakerLabels : null
                  }
                  speakerFaceResolutions={speakerFaceResolutions}
                  afterParagraph={(pIndex) => renderAfterParagraph(turn, pIndex)}
                  speakerPeople={turn.hereNow.people}
                  onOpenSpeakerName={
                    speakerEnabled
                      ? (entry, trigger) => {
                          if (entry.kind === "you") {
                            openDrawer({ kind: "here", turnId: turn.id }, trigger);
                          } else {
                            openDrawer(
                              { kind: "person", turnId: turn.id, personId: entry.personId },
                              trigger,
                            );
                          }
                        }
                      : null
                  }
                  onOpenSpeakerFace={
                    speakerEnabled && artEnabled
                      ? (resolution, _q, shown, trigger) => {
                          const person =
                            resolution.personId === "player"
                              ? null
                              : turn.hereNow.people.find((p) => p.id === resolution.personId);
                          const name =
                            resolution.personId === "player" ? "You" : (person?.label ?? "Speaker");
                          openArtLightbox(
                            {
                              key: `speaker-face:${turn.id}:${resolution.personId}`,
                              title: name,
                              location: turn.scene.location,
                              alt: `${name}'s portrait`,
                              urls: [...resolution.urls],
                              figureUrls: [...resolution.figureUrls],
                              startUrl: shown.url,
                              failedUrls: shown.failed,
                              figure: true,
                            },
                            trigger,
                          );
                        }
                      : null
                  }
                />
              </div>
            ) : null}

            {isHeadTurn && !stagedInstant && useInteractiveSpeaker ? (
              <SpeakerLabelStatus
                note={speakerStatus.note}
                offersRetry={speakerStatus.offersRetry}
                offersCheckAgain={speakerStatus.offersCheckAgain}
                onRetry={speakerStatus.onRetry}
                onCheckAgain={speakerStatus.onCheckAgain}
                testIdPrefix="play"
              />
            ) : null}

            {isHeadTurn && !stagedInstant && turn.recap ? (
              <p className="turn-recap-line" data-testid="play-recap" title="Turn recap">
                {turn.recap}
              </p>
            ) : null}

            {isHeadTurn && !stagedInstant && headTurnView && headTurnView.notices.length > 0 ? (
              <ul className="turn-notice-list" data-testid="notices">
                {headTurnView.notices.map((notice, noticeIndex) => (
                  <li key={`${notice.code}:${noticeIndex}`} data-testid="notice" className="turn-notice-item">
                    <span>{notice.message}</span>
                    {recordsFailure && notice.code === RECORDS_FAILURE_NOTICE_CODE ? (
                      <div className="tavola-actions records-failed-row" data-testid="records-failed-actions">
                        <button
                          type="button"
                          data-testid="records-failed-history"
                          onClick={() => handleSubviewChange({ kind: "history" })}
                        >
                          History
                        </button>
                        {recordsFailureTarget ? (
                          <button
                            type="button"
                            data-testid="records-failed-correct"
                            onClick={(event) =>
                              openCorrectionForTarget(recordsFailureTarget, event.currentTarget)
                            }
                          >
                            Correct
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}

            {!isHeadTurn && lookPrefs.playNotes ? (
              <div className="turn-notes-foot">
                <button
                  type="button"
                  className="turn-notes-link"
                  data-testid="turn-notes-link"
                  aria-haspopup="dialog"
                  onClick={(event) => openDrawer({ kind: "notes", turnId: turn.id }, event.currentTarget)}
                >
                  Turn notes
                </button>
              </div>
            ) : null}
          </div>

          {!stagedInstant ? (
            <aside className="turn-notes turn-scene-notes" aria-label={`Scene and notes for ${time}`}>
              <div className="turn-notes-inner">
                <div className="scene-note">
                  <span className="scene-note-label">In this scene</span>
                  {turn.hereNow.people.length === 0 ? (
                    <p className="alone-note">Only you here.</p>
                  ) : (
                    <ul className="scene-note-list">
                      {turn.hereNow.people.map((person) => (
                        <li key={person.id}>
                          <button
                            type="button"
                            className="who-row"
                            aria-haspopup="dialog"
                            onClick={(event) => openPersonFromHere(turn.id, person.id, event.currentTarget)}
                          >
                            {artEnabled && person.known ? (
                              <SpeakerPortrait
                                urls={artByTurn[turn.id]?.portraits?.[person.id]?.urls ?? null}
                                alt=""
                                faceFraming={artByTurn[turn.id]?.portraits?.[person.id]?.faceFraming ?? null}
                                {...autoPortraitFade(artByTurn[turn.id]?.portraits?.[person.id])}
                              />
                            ) : null}
                            <span className="who-name">{person.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <PinnedNotesForTurn turn={turn} allTurns={allTurns} hasOlderUnloaded={hasOlderUnloaded} />
              </div>
            </aside>
          ) : null}
        </article>
      </Fragment>
    );
  };

  // Opens the point-of-use correction drawer for a record shown in a drawer.
  // Corrections always apply to the head turn; the button is only offered
  // when the drawer's turn is the live current turn.
  const openCorrectionForTarget = (target: CorrectionDrawerTarget, trigger: HTMLElement | null) => {
    openDrawer({ kind: "correction", target }, trigger);
  };

  // Drawer content resolution from current loaded reader data only.
  const renderDrawerContent = () => {
    if (!currentDrawer) return null;
    if (currentDrawer.kind === "menu") {
      return (
        <MenuDrawerBody
          onSelect={(destination) => {
            closeDrawer();
            if (destination === "campaigns") {
              onBack();
              return;
            }
            const next = subviewForMenuDestination(destination);
            if (next) handleSubviewChange(next);
          }}
        />
      );
    }
    if (currentDrawer.kind === "correction") {
      const headSnapshot = headTurnView?.stateAfter;
      if (!headSnapshot || !headTurnView) {
        return (
          <p className="drawer-meta" data-testid="correction-drawer-unavailable">
            The campaign head is not loaded. Open Records from the Menu once the story loads.
          </p>
        );
      }
      return (
        <CorrectionDrawerBody
          campaignId={campaignId}
          headTurnId={headTurnView.id}
          headRequestId={headRequestId}
          snapshot={headSnapshot}
          target={currentDrawer.target}
          gmNotesOn={gmNotesOn}
          locked={correctionLocked}
          onCorrectionCommitted={onCorrectionCommitted}
          onRefreshHead={onRefreshHead}
          onAnnounce={onAnnounce}
        />
      );
    }
    if (currentDrawer.kind === "here") {
      const turn = resolveSafeHereDrawerTurn(currentDrawer.turnId);
      if (!turn) {
        return (
          <p className="drawer-meta" data-testid="here-now-redacted">
            Read a turn first to see its Here &amp; Now.
          </p>
        );
      }
      const isNow = Boolean(isLiveView && liveCurrentTurn && turn.id === liveCurrentTurn.id);
      return (
        <>
          {drawerStack.length > 1 ? (
            <div className="drawer-subnav">
              <button type="button" className="drawer-link" onClick={popDrawer}>
                ← Back
              </button>
            </div>
          ) : null}
          <HereNowDrawerBody
            turn={turn}
            isNow={isNow}
            playerName={playerName}
            onOpenPerson={(personId, btn) => openDrawer({ kind: "person", turnId: turn.id, personId }, btn)}
            onBranchFromTurn={(turnId, btn) => openBranchDrawerForTurn(turnId, btn)}
            branchDisabled={branchButtonDisabled}
            branchDisabledReason={branchButtonReason}
            artEnabled={artEnabled}
            portraits={drawerArtView(turn, hereDrawerUsesCorrectionProjection)?.portraits ?? {}}
            onOpenPortrait={openArtLightbox}
            autoFadeKeys={autoFadeKeysShown}
            onAutoFadeDone={handleAutoFadeDone}
            onPaintPerson={(personId, label, trigger) =>
              openPaintDialog(
                { kind: "person", turnId: hereDrawerArtSource?.id ?? turn.id, personId, label },
                trigger,
              )
            }
            autoStatusFor={isNow ? autoStatusForPerson : undefined}
            onCorrectScene={
              isNow
                ? (trigger) => openCorrectionForTarget({ kind: "scene", id: "", label: "the scene" }, trigger)
                : undefined
            }
            onCorrectQuest={
              isNow
                ? (questId, label, trigger) =>
                    openCorrectionForTarget({ kind: "quest", id: questId, label }, trigger)
                : undefined
            }
            onCorrectFact={
              isNow
                ? (factId, label, trigger) =>
                    openCorrectionForTarget({ kind: "fact", id: factId, label }, trigger)
                : undefined
            }
            onCorrectPerson={
              isNow
                ? (personId, label, trigger) =>
                    openCorrectionForTarget({ kind: "npc", id: personId, label }, trigger)
                : undefined
            }
          />
        </>
      );
    }
    if (currentDrawer.kind === "person") {
      const turn = projectedSourceById.get(currentDrawer.turnId) ?? resolveDrawerTurn(currentDrawer.turnId);
      if (!turn) return <p className="drawer-meta">That turn is not loaded on this page.</p>;
      const person = turn.hereNow.people.find((entry) => entry.id === currentDrawer.personId) ?? null;
      return (
        <>
          <div className="drawer-subnav">
            <button type="button" className="drawer-link" onClick={popDrawer}>
              ← Back
            </button>
            <span className="drawer-meta">{timeLabel(turn.scene.time)}</span>
          </div>
          <PersonDrawerBody
            turn={turn}
            person={person}
            personId={currentDrawer.personId}
            playerName={playerName}
            onOpenPerson={(id, btn) => openDrawer({ kind: "person", turnId: turn.id, personId: id }, btn)}
            artEnabled={artEnabled}
            portraits={drawerArtView(turn, true)?.portraits ?? {}}
            onOpenPortrait={openArtLightbox}
            autoFadeKeys={autoFadeKeysShown}
            onAutoFadeDone={handleAutoFadeDone}
            onPaintPerson={(personId, label, trigger) =>
              openPaintDialog(
                {
                  kind: "person",
                  turnId: artSourceTurnIdForRow({
                    turnId: currentDrawer.turnId,
                    usesCorrectionProjection: true,
                    binding: correctionArtBinding,
                  }),
                  personId,
                  label,
                },
                trigger,
              )
            }
            autoStatusFor={
              isLiveView && liveCurrentTurn && turn.id === liveCurrentTurn.id
                ? autoStatusForPerson
                : undefined
            }
            onCorrectPerson={
              isLiveView && liveCurrentTurn && turn.id === liveCurrentTurn.id && person?.known
                ? (personId, label, trigger) =>
                    openCorrectionForTarget({ kind: "npc", id: personId, label }, trigger)
                : undefined
            }
          />
        </>
      );
    }
    if (currentDrawer.kind === "story-so-far" && currentPage) {
      const displayPage = { ...currentPage, turns: projectedDisplayPageTurns };
      return (
        <StorySoFarDrawerBody
          page={displayPage}
          chainTurns={projectedSourceTurns}
          readMark={readMark}
          readingTurnId={readingTurnId}
          isLiveView={isLiveView}
          findQuery={findQuery}
          findResult={findResult}
          findTokens={findTokens}
          olderLoading={isLiveView && archiveLoading}
          olderError={isLiveView ? archiveError : null}
          hasOlderUnloaded={findHasOlderUnloaded}
          searchedRecaps={findPool.searchedRecaps}
          reachedPageTurnCount={findPool.reachedPageTurnCount}
          oldestSearchedStoryPoint={findPool.oldestSearchedStoryPoint}
          onLoadMoreOlder={() => void loadFindArchiveMore()}
          onRetryOlder={() => void loadFindArchiveMore()}
          jumpError={jumpError}
          onRetryJump={
            lastSearchJumpRef.current
              ? () => {
                  const targetId = lastSearchJumpRef.current;
                  if (targetId) void runJumpToTurnFromDrawer(targetId);
                }
              : null
          }
          onJumpTurn={(turnId) => void runJumpToTurnFromDrawer(turnId)}
          onSelectFindItem={onSelectFindItem}
          canOpenWelcomeBack={canOpenWelcomeBack}
          onOpenWelcomeBack={() => openWelcomeBackFromDrawer()}
          onCopyChapter={() => void runCopyChapter()}
          onDownloadChapter={runDownloadChapter}
          onDownloadLoaded={runDownloadLoaded}
        />
      );
    }
    if (currentDrawer.kind === "rail") {
      return (
        <RailBook
          rail={rail}
          pageTurns={readPageTurnsForRail}
          activeTurnId={activeTurnId}
          onSelectChapter={(key) => {
            retireHint("chapters");
            closeDrawer();
            selectPage(key);
          }}
          onJumpTurn={(turnId, trigger) => {
            retireHint("scenes");
            onJumpPlaceFromDrawer(turnId, trigger);
          }}
          otherLines={otherRailLines}
          labelTurns={allTurns}
          onSelectLine={(lineId) => {
            closeDrawer();
            void runSelectLineById(lineId);
          }}
          idPrefix="drawer-rail"
        />
      );
    }
    if (currentDrawer.kind === "lines") {
      return (
        <LinesDrawerBody
          lines={lineSummariesForUi}
          fallbackLines={progressLines}
          activeLineId={activeLineId}
          loadedTurns={allTurns}
          maxLines={maxLines}
          busy={lineActionBusy}
          busyLineId={lineBusyLineId}
          turnJobActive={turnJobActive || actJobActive}
          sending={sending}
          resolutionJobActive={resolutionJobActive}
          error={lineActionError}
          onSelectLine={(lineId) => void runSelectLineById(lineId)}
          onOpenCurrentLine={() => {
            closeDrawer();
            backToLive();
          }}
        />
      );
    }
    if (currentDrawer.kind === "branch") {
      const turn = resolveDrawerTurn(currentDrawer.turnId);
      if (!turn) return <p className="drawer-meta">That turn is not loaded on this page.</p>;
      const liveLast = livePage?.turns[livePage.turns.length - 1] ?? null;
      const fromEarlierPage = liveLast !== null && turnChapterRef(turn).key !== turnChapterRef(liveLast).key;
      return (
        <BranchDrawerBody
          key={turn.id}
          turn={turn}
          activeLineName={activeLineName}
          laterCount={branchLaterTurnCount(turn.id, allTurns)}
          fromEarlierPage={fromEarlierPage}
          lineCount={progressLines.length}
          linesMax={maxLines}
          turnJobActive={turnJobActive || actJobActive}
          sending={sending}
          resolutionJobActive={resolutionJobActive}
          busy={lineActionBusy}
          error={branchError}
          onCancel={closeDrawer}
          onBack={popDrawer}
          showBack={drawerStack.length > 1}
          onStart={(name) => void runStartBranch(turn.id, name, branchTurnLabel(turn.storyPoint))}
        />
      );
    }
    if (currentDrawer.kind === "marked") {
      return (
        <MarkedDrawerBody
          turns={markedTurns}
          loading={markedLoading}
          error={markedError}
          onRetry={() => void loadMarkedOlderPages()}
          onJumpTurn={handleJumpTurn}
        />
      );
    }
    if (currentDrawer.kind === "look") {
      return (
        <LookDrawerBody
          prefs={lookPrefs}
          resolvedTheme={resolvedTheme}
          hostReduce={hostReduce}
          deviceReduce={deviceReduce}
          onChange={patchLookPrefs}
        />
      );
    }
    if (currentDrawer.kind === "notes") {
      if (!lookPrefs.playNotes) return null;
      return (
        <div className="drawer-notes-slot">
          <p className="drawer-meta">Notes for this turn. Saved on this Turn only.</p>
          <TurnNotesControl
            key={currentDrawer.turnId}
            campaignId={campaignId}
            turnId={currentDrawer.turnId}
            onAnnounce={onAnnounce}
          />
        </div>
      );
    }
    return null;
  };

  const drawerTitle = () => {
    if (!currentDrawer) return "";
    if (currentDrawer.kind === "here") {
      const turn = resolveSafeHereDrawerTurn(currentDrawer.turnId);
      if (!turn) return "Here & Now";
      const isNow = Boolean(isLiveView && liveCurrentTurn && turn.id === liveCurrentTurn.id);
      return isNow ? "Here & Now" : "Here & Now then";
    }
    if (currentDrawer.kind === "person") {
      const turn = projectedSourceById.get(currentDrawer.turnId) ?? resolveDrawerTurn(currentDrawer.turnId);
      const person = turn?.hereNow.people.find((entry) => entry.id === currentDrawer.personId);
      return person?.label ?? "Person";
    }
    if (currentDrawer.kind === "story-so-far") return "Story so far";
    if (currentDrawer.kind === "rail") return "Your story";
    if (currentDrawer.kind === "lines") return "Story lines";
    if (currentDrawer.kind === "branch") {
      const turn = currentDrawer.turnId ? resolveDrawerTurn(currentDrawer.turnId) : null;
      return turn ? `New line from ${branchTurnLabel(turn.storyPoint)}` : "New line";
    }
    if (currentDrawer.kind === "marked") return "Marked moments";
    if (currentDrawer.kind === "look") return "Look";
    if (currentDrawer.kind === "notes") return "Turn notes";
    if (currentDrawer.kind === "menu") return campaignTitle;
    if (currentDrawer.kind === "correction") return `Correct ${currentDrawer.target.label}`;
    return "";
  };

  const canLoadEarlier = hasOlderUnloaded && !readerLoadingEarlier;

  const disabledCheckReason = connectionMissing
    ? "Choose a Narrator connection in Settings before resolving the check."
    : resolutionJobActive || sending
      ? "The check is being resolved."
      : null;

  const retryReaderRefresh = () => {
    retryKeepPageRef.current = true;
    setReaderAttempt((value) => value + 1);
  };

  const readerRefreshNotice = (
    <div
      className="status-block reader-stale-box"
      data-testid="reader-stale-notice"
      data-has-error={readerError ? "true" : "false"}
    >
      <p className="status-phase">{readerError ? "Latest turn not loaded" : "Loading the latest turn"}</p>
      <p className="status-hint">
        {readerError
          ? "You are reading a cached page. Sending and checks are paused until the latest turn loads."
          : "Sending and checks wait until the latest turn arrives. Your draft is kept."}
      </p>
      {readerError ? (
        <div className="stream-error" data-testid="reader-error">
          <p>{readerError.message}</p>
          <button
            type="button"
            className="btn secondary"
            data-testid="reader-retry"
            onClick={retryReaderRefresh}
          >
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      ref={playUiRef}
      className={`play-ui themed ${inertFlags.top ? "has-overlay" : ""}${reducedMotion ? " reduce-motion" : ""}${isPhoneLayout ? " is-phone" : ""}`}
      data-mode={resolvedTheme}
      data-hour={currentHourPart}
      data-art={lookPrefs.art ? "on" : "off"}
      data-paint={lookPrefs.art ? lookPrefs.paint : "off"}
      data-text-size={lookPrefs.textSize}
    >
      <div
        className="play-ui-layout"
        ref={layoutRef}
        style={isPlayTab && shellHeight ? { height: shellHeight } : undefined}
      >
        {isPlayTab ? (
          <a
            className="skip-link"
            href="#tavola-story-scroll"
            onClick={(event) => {
              event.preventDefault();
              scrollRef.current?.focus({ preventScroll: false });
            }}
          >
            Skip to story
          </a>
        ) : null}
        {isPlayTab ? (
          <a
            className="skip-link"
            href="#tavola-composer-text"
            onClick={(event) => {
              event.preventDefault();
              const rootNode = event.currentTarget.getRootNode();
              const focusTarget = () => {
                const target =
                  (rootNode instanceof ShadowRoot
                    ? (rootNode.querySelector<HTMLElement>(
                        '[data-testid="instant-check-roll"]:not([disabled])',
                      ) ??
                      (pendingCheck && liveActionReady
                        ? rootNode.querySelector<HTMLElement>('[data-testid="check-roll"]')
                        : null))
                    : null) ??
                  (rootNode instanceof ShadowRoot
                    ? rootNode.querySelector<HTMLElement>('[data-testid="composer-text"]:not([disabled])')
                    : null);
                if (target) {
                  // Focus can scroll the target into view; that movement is
                  // programmatic, never a deliberate upward gesture.
                  scrollIntentRef.current = noteProgrammaticScroll(
                    scrollIntentRef.current,
                    performance.now(),
                  );
                  target.focus();
                } else scrollRef.current?.focus();
              };
              if (!pendingCheck && !isHeadInstantStaged && isPhoneLayout) {
                pinPhoneBarOpen();
                requestAnimationFrame(focusTarget);
              } else {
                focusTarget();
              }
            }}
          >
            Skip to your turn
          </a>
        ) : null}
        <div className={`bgwrap tone-bg`} aria-hidden="true">
          <div ref={paintingLayerARef} className="bg-layer" data-testid="painting-layer-a" />
          <div ref={paintingLayerBRef} className="bg-layer" data-testid="painting-layer-b" />
          <div className="bg-veil" />
        </div>

        <header className="masthead">
          <div className="brand">
            <BrandGlyph />
            <span className="brand-name">Tavola</span>
          </div>
          {isPlayTab && sceneBarTurn ? (
            <button
              type="button"
              className={`campaign-btn${hintTargets.has("masthead-here") ? " hint-point" : ""}`}
              aria-haspopup="dialog"
              title="Open Here & Now"
              data-testid="masthead-here-button"
              onClick={(event) => {
                retireHint("here");
                openDrawer({ kind: "here", turnId: sceneBarTurn.id }, event.currentTarget);
              }}
            >
              <strong>{campaignTitle}</strong>
              <span className="mast-sub">
                <span className="mast-time" title={sceneBarLocationTitle}>
                  {sceneBarLocationLabel} · {timeLabel(sceneBarTurn.scene.time)}
                </span>
              </span>
            </button>
          ) : (
            <div className="campaign-heading-static">
              <strong>{campaignTitle}</strong>
            </div>
          )}
          <div className="mast-actions">
            {playChecking ? (
              <span className="mast-status" data-testid="play-checking">
                Checking the campaign.
              </span>
            ) : null}
            <button
              type="button"
              className="mast-btn"
              aria-haspopup="dialog"
              data-testid="look-button"
              onClick={(event) => openDrawer({ kind: "look" }, event.currentTarget)}
            >
              Look
            </button>
            <button
              type="button"
              className="mast-btn"
              aria-haspopup="dialog"
              data-testid="menu-button"
              onClick={(event) => openDrawer({ kind: "menu" }, event.currentTarget)}
            >
              Menu
            </button>
          </div>
        </header>

        {isPlayTab ? (
          <div
            className={`play-stage-wrap${!isLiveView ? " is-page-mode" : ""}${slimState.quiet && pendingCheck ? " quiet-table" : ""}${reducedMotion ? " reduce-motion" : ""}`}
            ref={stageWrapRef}
            data-testid="play-turn"
          >
            <div className="quiet-scrim" aria-hidden="true" />
            <div className="main">
              <nav
                className={`recap${hintTargets.has("rail") ? " hint-point" : ""}`}
                aria-label="Stories, chapters and places"
              >
                <p className="rail-title">Your story</p>
                <RailBook
                  rail={rail}
                  pageTurns={readPageTurnsForRail}
                  activeTurnId={activeTurnId}
                  onSelectChapter={(key) => {
                    retireHint("chapters");
                    selectPage(key);
                  }}
                  onJumpTurn={(turnId) => {
                    retireHint("scenes");
                    jumpToTurnOnScreen(turnId);
                  }}
                  otherLines={otherRailLines}
                  labelTurns={allTurns}
                  onSelectLine={(lineId) => void runSelectLineById(lineId)}
                />
                {currentDueLine ? (
                  <p className="recap-note rail-due-note" data-testid="rail-due-line">
                    {currentDueLine}
                  </p>
                ) : null}
              </nav>

              <main className={`stage${!isLiveView ? " is-page" : ""}`} aria-label="Story">
                <div
                  className={`scroll${reducedMotion ? "" : " smooth-scroll"}`}
                  id="tavola-story-scroll"
                  ref={attachScrollerRef}
                  tabIndex={0}
                  role="region"
                  aria-label={isLiveView ? "Story text" : "Earlier chapter"}
                  data-testid="story-scroll"
                  onFocusCapture={(event) => {
                    const target = event.target;
                    if (target instanceof HTMLElement && scrollRef.current !== null) {
                      storyFocusLocatorRef.current = storyFocusLocator(
                        turnIdForElement(target, scrollRef.current),
                        target.getAttribute("data-testid"),
                      );
                    }
                  }}
                >
                  {readerLoading && chunks.length === 0 ? (
                    <p className="stream-note" data-testid="reader-loading">
                      Loading story.
                    </p>
                  ) : null}
                  {readerError && chunks.length === 0 ? (
                    <div className="stream-error" data-testid="reader-error">
                      <p>{readerError.message}</p>
                      <button
                        type="button"
                        className="btn secondary"
                        data-testid="reader-retry"
                        onClick={() => setReaderAttempt((value) => value + 1)}
                      >
                        Retry
                      </button>
                    </div>
                  ) : null}

                  {currentPage ? (
                    <div className={`stream${!isLiveView ? " page-stream" : ""}`}>
                      {!isLiveView ? (
                        <header className="chapter-open" data-page-key={currentPage.key}>
                          <p className="chapter-kicker">
                            Story {currentPage.story}
                            {currentPage.storyEnd ? " · Story complete" : ""}
                          </p>
                          <h2 className="chapter-name">Chapter {currentPage.chapter}</h2>
                          {currentPage.chapterCard?.storyEnd ? (
                            <p className="chapter-new-story">End of the story</p>
                          ) : null}
                          {previousChapterSummary && previousChapterSummary.recaps.length > 0 ? (
                            <details className="prev-fold" data-testid="previously-fold">
                              <summary>
                                <span>Previously</span>
                                <span className="prev-sum-sub">{previousChapterSummary.title}</span>
                              </summary>
                              <ul className="recap-list prev-list">
                                {previousChapterSummary.recaps.map((row) => (
                                  <li key={row.turnId}>
                                    <div className="prev-recap">
                                      <span className="recap-meta">{row.meta}</span>
                                      <span className="recap-text">{row.recap}</span>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                              <button
                                type="button"
                                className="page-turn prev-open-page"
                                data-testid="previously-open-page"
                                onClick={() => selectPage(previousChapterSummary.pageKey)}
                              >
                                Read Chapter {previousChapterSummary.chapterNumber} →
                              </button>
                            </details>
                          ) : null}
                        </header>
                      ) : null}

                      {currentPageIndex === 0 && hasOlderUnloaded ? (
                        <div className="load-earlier-row">
                          <button
                            type="button"
                            className="btn secondary small-btn"
                            data-testid="load-earlier-turns"
                            disabled={readerLoadingEarlier}
                            onClick={() => void loadEarlier()}
                          >
                            {readerLoadingEarlier ? "Loading earlier turns…" : "Load earlier turns"}
                          </button>
                        </div>
                      ) : null}

                      {isEarlierPageView && !liveActionReady ? readerRefreshNotice : null}

                      {readerEarlierError ? (
                        <div className="stream-error" data-testid="reader-earlier-error">
                          <p>{readerEarlierError.message}</p>
                          <button
                            type="button"
                            className="btn secondary"
                            data-testid="reader-earlier-retry"
                            onClick={() => void loadEarlier()}
                          >
                            Retry
                          </button>
                        </div>
                      ) : null}

                      {streamDisplayPageTurns.map((turn, index) => renderTurn(turn, index))}

                      {currentPage.chapterCard && !isHeadInstantStaged ? (
                        <section
                          className="chapter-close"
                          aria-label={currentPage.chapterCard.title}
                          data-testid="chapter-card"
                        >
                          <p className="cc-kicker">
                            Story {currentPage.chapterCard.story} · End of Chapter{" "}
                            {currentPage.chapterCard.storyChapter}
                            {currentPage.chapterCard.storyEnd ? " · End of the story" : ""}
                          </p>
                          <h3 className="cc-title" data-testid="chapter-card-title">
                            {currentPage.chapterCard.title}
                          </h3>
                          {currentPage.chapterCard.storyEnd ? (
                            <>
                              <p className="cc-story-end" data-testid="chapter-card-story-end">
                                {CHAPTER_CARD_STORY_END_LABEL}
                              </p>
                              <p className="cc-story-continue" data-testid="chapter-card-story-continue">
                                {CHAPTER_CARD_STORY_CONTINUE_TEXT}
                              </p>
                            </>
                          ) : null}
                          {currentPage.chapterCard.choice ? (
                            <p className="cc-choice" data-testid="chapter-card-choice">
                              You chose: {currentPage.chapterCard.choice}
                            </p>
                          ) : null}
                          {currentPage.chapterCard.recaps.length > 0 ? (
                            <ul className="chapter-recap-list" data-testid="chapter-card-recap">
                              {currentPage.chapterCard.recaps.map((recap, index) => (
                                <li key={index}>{recap}</li>
                              ))}
                            </ul>
                          ) : null}
                          {isLiveView && closingTurnId !== null && !chapterTurnedLocally ? (
                            <button
                              type="button"
                              className="btn primary turn-page-btn"
                              data-testid="turn-page-button"
                              onClick={() => {
                                setTurnedClosingIds((previous) => ({
                                  ...previous,
                                  [closingTurnId]: true,
                                }));
                                // Touch: open the bar to p=1 and focus the Say/Do
                                // group, never the textarea. Desktop keeps the box.
                                if (isPhoneLayout && isTouch) {
                                  pinPhoneBarOpen();
                                  onAnnounce("Turned the page. Write your next action to continue.");
                                  requestAnimationFrame(() => {
                                    intentGroupRef.current?.focus({ preventScroll: true });
                                  });
                                } else {
                                  if (isPhoneLayout) {
                                    pinPhoneBarOpen();
                                  }
                                  onAnnounce("Turned the page. Write your next action to continue.");
                                  requestAnimationFrame(() => {
                                    textareaRef.current?.focus({ preventScroll: true });
                                  });
                                }
                              }}
                            >
                              {currentPage.chapterCard.storyEnd
                                ? "Turn the page: a new story →"
                                : "Turn the page →"}
                            </button>
                          ) : null}
                        </section>
                      ) : null}

                      {isLiveView ? (
                        <div className="live-tail" data-testid="live-tail">
                          {connectionMissing ? (
                            <div
                              className="status-block no-connection-block"
                              data-testid="play-no-connection"
                            >
                              <p className="status-phase">No Narrator connection</p>
                              <p className="status-hint">
                                Choose a Narrator connection in Settings before you play turns, Roll, or
                                Regenerate.
                              </p>
                              <div className="fail-actions">
                                <button
                                  type="button"
                                  className="btn secondary"
                                  data-testid="play-open-settings"
                                  onClick={() => handleSubviewChange({ kind: "settings" })}
                                >
                                  Open Settings
                                </button>
                              </div>
                            </div>
                          ) : null}
                          {headTurnView?.stateAfter.planOutputExhausted && planOutputExhausted ? (
                            <p className="stream-note" data-testid="plan-output-exhausted-notice">
                              {planOutputExhausted.message}
                            </p>
                          ) : null}
                          {actJobActive && pendingCheck === null ? (
                            <div
                              className="pending-turn status-block"
                              data-testid="act-running"
                              ref={waitingBlockRef}
                              tabIndex={-1}
                            >
                              {job ? (
                                <WaitingDetails
                                  elapsedMs={elapsedMs}
                                  narratorLabel={narratorLabel}
                                  testIdPrefix="act"
                                  canCancel={jobCancelAvailable(job)}
                                  phase={job.phase}
                                  status={job.status}
                                  cancelBlocked={cancelBlocked}
                                  roll={job.roll ?? null}
                                />
                              ) : (
                                <p data-testid="act-starting">Starting the turn.</p>
                              )}
                              {jobCancelAvailable(job) ? (
                                <div className="tavola-actions">
                                  <button
                                    type="button"
                                    className="btn secondary"
                                    data-testid="act-cancel"
                                    onClick={onCancelJob}
                                    disabled={cancelling}
                                  >
                                    {cancelling ? "Cancelling..." : "Cancel"}
                                  </button>
                                </div>
                              ) : null}
                              {pollError ? (
                                <div className="status-hint">
                                  <p>{pollError.message}</p>
                                  <button type="button" data-testid="act-poll-retry" onClick={onPollRetry}>
                                    Retry
                                  </button>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {!liveActionReady ? readerRefreshNotice : null}

                          {pendingCheck && liveActionReady ? (
                            <div className="hinge-zone" data-testid="hinge-zone">
                              {streamHintView ? (
                                <HintCard
                                  view={streamHintView}
                                  onGotIt={() => dismissHint(streamHintView.id)}
                                />
                              ) : null}
                              <PendingCheckPanel
                                check={pendingCheck}
                                actionText={publicCheckActionText(headTurnView)}
                                canResolve={canResolve}
                                resolutionRunning={resolutionJobActive}
                                disabledReason={disabledCheckReason}
                                reducedMotion={reducedMotion}
                                job={job}
                                elapsedMs={elapsedMs}
                                narratorLabel={narratorLabel}
                                cancelling={cancelling}
                                cancelBlocked={cancelBlocked}
                                pollError={pollError}
                                highlightHint={visibleHintId === "check"}
                                onRoll={() => {
                                  if (liveActionReady) handleResolveAction("roll", pendingCheck.id);
                                }}
                                onBackOff={() => {
                                  if (liveActionReady) handleResolveAction("back_off", pendingCheck.id);
                                }}
                                onCancel={onCancelJob}
                                onPollRetry={onPollRetry}
                                panelRef={(node) => {
                                  checkPanelRef.current = node;
                                }}
                                rollButtonRef={(node) => {
                                  checkRollButtonRef.current = node;
                                }}
                              />
                            </div>
                          ) : null}

                          {regenerateProgressElement}
                        </div>
                      ) : null}
                    </div>
                  ) : !readerLoading ? (
                    <p className="stream-note">No story turns are loaded yet.</p>
                  ) : null}
                </div>

                {pendingCheck && isLiveView && liveActionReady && !resolutionJobActive ? (
                  <SlimCheckBar
                    visible={slimState.visible}
                    compact={slimState.compact}
                    check={pendingCheck}
                    running={false}
                    phaseLabel={null}
                    canCancel={false}
                    canResolve={canResolve}
                    onRoll={() => {
                      if (liveActionReady) handleResolveAction("roll", pendingCheck.id);
                    }}
                    onBackOff={() => {
                      if (liveActionReady) handleResolveAction("back_off", pendingCheck.id);
                    }}
                    onCancel={onCancelJob}
                  />
                ) : null}

                {/* Item 5: the sign. A quiet pill at the bottom edge of the
                    visible story, above the fade, on the live page only. It
                    never focuses the textarea. */}
                {signView ? (
                  <button
                    type="button"
                    className={`story-sign${signView.amber ? " is-amber" : ""}${signView.kind === "failed" ? " is-failed" : ""}${hintTargets.has("story-sign") ? " hint-point" : ""}`}
                    data-testid="story-sign"
                    data-sign-kind={signView.kind}
                    onClick={() => {
                      const scroller = scrollRef.current;
                      if (!scroller) return;
                      if (signView.kind === "latest") retireHint("reading");
                      if (signView.target === "block") {
                        // Writing or failure. On a compact phone the failure
                        // block lives inside the collapsed composer, so open
                        // the bar first to give it a real visible destination,
                        // then wait for the opening animation to settle before
                        // scrolling and focusing. Never focus the textarea.
                        const barOpening = isPhoneLayout && signView.kind === "failed";
                        if (barOpening) {
                          pinPhoneBarOpen();
                        }
                        const rootNode = scroller.getRootNode();
                        const findBlock = (): HTMLElement | null =>
                          signView.kind === "failed" ? queryActError(rootNode) : waitingBlockRef.current;
                        // Wait for the bar animation (240ms) to settle so the
                        // scroll target is computed from the final layout;
                        // reduced motion settles immediately.
                        const settleMs = barOpening && !reducedMotion ? PHONE_BAR_ANIMATE_MS + 40 : 0;
                        window.setTimeout(() => {
                          const block = findBlock();
                          if (!block) {
                            measureSignRef.current();
                            return;
                          }
                          // Instant placement, matching the turn-target branch and
                          // jumpToTurnOnScreen: the focus below races a smooth
                          // glide and can cancel it mid-flight, leaving the
                          // block off-screen.
                          scrollIntentRef.current = noteProgrammaticScroll(
                            scrollIntentRef.current,
                            performance.now(),
                          );
                          block.scrollIntoView({
                            block: "nearest",
                            inline: "nearest",
                            behavior: "auto",
                          });
                          // Honest focus: the revealed Retry / Check again
                          // button for a failure, the waiting block itself
                          // (tabIndex -1) for writing, and the story scroller
                          // as fallback — never the textarea. Verify the focus
                          // actually moved.
                          const focusTarget =
                            signView.kind === "failed"
                              ? (block.querySelector<HTMLElement>(
                                  '[data-testid="act-retry"], [data-testid="act-check-again"]',
                                ) ?? block)
                              : block;
                          const root = focusTarget.getRootNode();
                          focusTarget.focus({ preventScroll: true });
                          const active =
                            root instanceof ShadowRoot ? root.activeElement : document.activeElement;
                          if (active !== focusTarget) {
                            scroller.focus({ preventScroll: true });
                          }
                          // Re-measure once the scroll settles so the sign
                          // clears when its target is revealed and never stays
                          // stuck visible.
                          window.setTimeout(() => measureSignRef.current(), 60);
                        }, settleMs);
                        return;
                      }
                      // Turn target: the unread arrived Turn, else the latest. Instant
                      // placement, matching jumpToTurnOnScreen: a smooth glide
                      // raced by the immediate focus({ preventScroll: true })
                      // can be cancelled mid-flight and leave the first line
                      // off the top, so the sign tap places the first line
                      // instantly and then focuses.
                      const targetId = unreadArrivedTurnIdRef.current ?? latestReaderTurn?.id ?? null;
                      if (targetId) {
                        const article = scroller.querySelector<HTMLElement>(
                          `[data-turn-id="${CSS.escape(targetId)}"]`,
                        );
                        if (article) {
                          const sr = scroller.getBoundingClientRect();
                          const r = article.getBoundingClientRect();
                          scrollIntentRef.current = noteProgrammaticScroll(
                            scrollIntentRef.current,
                            performance.now(),
                          );
                          scroller.scrollTo({
                            top: Math.max(0, scroller.scrollTop + (r.top - sr.top) - 24),
                            behavior: "auto",
                          });
                          setActiveTurnId(targetId);
                          article.focus({ preventScroll: true });
                          window.setTimeout(() => measureSignRef.current(), 60);
                        }
                      }
                    }}
                  >
                    {signView.label}
                  </button>
                ) : null}
              </main>
            </div>

            <div
              className={`dock${!isLiveView ? " is-page" : ""}${dockChapterClosed ? " chapter-closed" : ""}${pendingCheck && isLiveView && liveActionReady ? " is-check-pending" : ""}${isPhoneLayout && isLiveView && liveActionReady && !pendingCheck && !dockChapterClosed ? " phone-bar" : ""}`}
              ref={dockRef}
              role="region"
              aria-label="Write your turn"
              data-reader-ready={liveActionReady ? "true" : "false"}
              onFocus={(event) => {
                if (!isPhoneLayout) return;
                const target = event.target;
                if (!(target instanceof HTMLElement) || target.closest(".dock-strip")) return;
                // Focusing a dock hint's Got it button never expands the phone dock
                // or moves the target mid-tap. Only the write strip opens the dock.
                if (target.closest(".hint-slot")) return;
                // Focusing inside the composer region (other than the textarea,
                // which has its own pin) opens the bar.
                if (target.closest(".composer-region") && !(target instanceof HTMLTextAreaElement)) {
                  pinPhoneBarOpen();
                }
              }}
            >
              <div className="dock-inner">
                {/* Phone: hint slot sits outside the traded height, directly
                    above the strip. Desktop keeps it inside composer-region. */}
                {isPhoneLayout && isLiveView && dockHintView ? (
                  <div className="hint-slot" data-testid="hint-slot">
                    <HintCard view={dockHintView} onGotIt={() => dismissHint(dockHintView.id)} />
                  </div>
                ) : null}
                {isPhoneLayout && liveActionReady && isLiveView && currentPage !== null ? (
                  <div className="dock-strip" ref={dockStripRef}>
                    <button
                      type="button"
                      className={`strip-write${hintTargets.has("dock-strip") ? " hint-point" : ""}`}
                      data-testid="dock-strip-write"
                      disabled={!liveActionReady || (actJobActive && pendingCheck === null)}
                      ref={stripWriteRef}
                      onClick={() => {
                        // Tapping the strip opens the bar to p=1 with Ideas shown
                        // (unless hidden in Look or closed by the player since the
                        // bar last fully lowered). Focus goes to the Ideas toggle
                        // (Here & Now when Ideas are hidden), never to the
                        // textarea, so no keyboard opens.
                        pinPhoneBarOpen();
                        if (showIdeas && !ideasClosedByPlayerRef.current) {
                          setIdeasOpen(true);
                          // The post-commit re-measure effect re-measures once
                          // the expanded Ideas panel has rendered.
                        }
                        requestAnimationFrame(() => {
                          const focusTarget = showIdeas ? ideasToggleRef.current : hereBarRef.current;
                          focusTarget?.focus({ preventScroll: true });
                        });
                      }}
                    >
                      <span className="strip-where" title={sceneBarLocationTitle}>
                        {sceneBarTurn
                          ? `${sceneBarLocationLabel} · ${partLabel(sceneBarTurn.scene.time.part)}`
                          : campaignTitle}
                      </span>
                      <span className="strip-cta" data-testid="strip-cta">
                        {actJobActive && pendingCheck === null
                          ? "Write"
                          : composer.text.trim()
                            ? "Continue"
                            : "Write"}
                      </span>
                    </button>
                  </div>
                ) : null}
                <section
                  className="composer-region"
                  ref={composerRegionRef}
                  aria-label="Your action"
                  data-testid="composer"
                  data-reader-ready={liveActionReady ? "true" : "false"}
                >
                  {!isPhoneLayout && dockHintView ? (
                    <div className="hint-slot" data-testid="hint-slot">
                      <HintCard view={dockHintView} onGotIt={() => dismissHint(dockHintView.id)} />
                    </div>
                  ) : null}
                  {isEarlierPageView ? (
                    <div className="page-bar" data-testid="page-bar">
                      <p className="page-bar-where" data-testid="page-bar-where">
                        An earlier page · <b>Story {currentPage?.story}</b> · Chapter {currentPage?.chapter}
                      </p>
                      <div className="page-bar-nav">
                        <button
                          type="button"
                          className="btn secondary"
                          data-testid="page-earlier"
                          disabled={currentPageIndex === 0 && !canLoadEarlier}
                          onClick={() => {
                            if (currentPageIndex > 0 && pages[currentPageIndex - 1]) {
                              selectPage(pages[currentPageIndex - 1]!.key);
                            } else {
                              void loadEarlier();
                            }
                          }}
                        >
                          ← Earlier
                        </button>
                        <button
                          type="button"
                          className="btn secondary"
                          data-testid="page-next"
                          disabled={!livePage}
                          onClick={() => {
                            if (!livePage) return;
                            const next = pages[currentPageIndex + 1] ?? livePage;
                            selectPage(next.key, next.key === livePage.key);
                          }}
                        >
                          {currentPageIndex === pages.length - 2 ? "Next: where I was →" : "Next →"}
                        </button>
                        <button
                          type="button"
                          className="btn primary"
                          data-testid="page-present"
                          disabled={!livePage}
                          onClick={backToLive}
                        >
                          Back to where I was
                        </button>
                      </div>
                      {currentPage && currentPage.turns.length > 0 ? (
                        <div className="page-branch-row">
                          <button
                            type="button"
                            className="btn secondary small-btn"
                            data-testid="page-branch-button"
                            disabled={branchButtonDisabled}
                            onClick={(event) => {
                              const target = currentPage.turns[currentPage.turns.length - 1];
                              if (target) openBranchDrawerForTurn(target.id, event.currentTarget);
                            }}
                          >
                            Branch from this page
                          </button>
                          {branchButtonDisabled && branchButtonReason ? (
                            <span className="drawer-meta page-branch-reason">{branchButtonReason}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : isLiveView ? (
                    <>
                      <div className="now-line">
                        <button
                          type="button"
                          className={`line-chip${activeLineRecord === null || progressLines[0]?.id === activeLineId ? " is-main" : ""}`}
                          aria-haspopup="dialog"
                          aria-label={`Story lines. Now on ${activeLineName}. Open`}
                          title={`Story lines — now on ${activeLineName}`}
                          data-testid="line-chip"
                          onClick={(event) => openLinesDrawer(event.currentTarget)}
                        >
                          <svg className="line-chip-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M4 3.2v4c0 2.7 1.7 4.2 4.6 5"
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinecap="round"
                            />
                            <path
                              d="M4 7.2c3.7.9 6.3 2.4 9.1 5"
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinecap="round"
                              opacity=".55"
                            />
                            <circle cx="4" cy="3" r="1.5" fill="currentColor" />
                          </svg>
                          <span className="line-chip-name">{activeLineName}</span>
                        </button>
                        <button
                          type="button"
                          className={`hn${hintTargets.has("here-bar") ? " hint-point" : ""}`}
                          aria-haspopup="dialog"
                          aria-label={
                            sceneBarTurn
                              ? `Here and Now: ${sceneBarTurn.scene.location}, ${timeLabel(sceneBarTurn.scene.time)}, ${sceneNames.length ? "with " + sceneNames.join(", ") : "on your own"}. Open`
                              : "Here and Now. Open"
                          }
                          data-testid="here-now-bar"
                          ref={hereBarRef}
                          onClick={(event) => {
                            if (sceneBarTurn) {
                              retireHint("here");
                              openDrawer({ kind: "here", turnId: sceneBarTurn.id }, event.currentTarget);
                            }
                          }}
                        >
                          <span className="hn-txt">
                            <b>Here &amp; Now</b>
                            {sceneBarTurn ? (
                              <>
                                <span className="hn-where" title={sceneBarLocationTitle}>
                                  <span className="hn-dot"> · </span>
                                  {sceneBarLocationLabel}, {partLabel(sceneBarTurn.scene.time.part)}
                                </span>
                                {sceneNames.length > 0 ? (
                                  <span className="hn-names"> · {sceneNames.join(", ")}</span>
                                ) : (
                                  <span className="hn-names"> · on your own</span>
                                )}
                              </>
                            ) : null}
                          </span>
                          <span className="hn-open" aria-hidden="true">
                            Open
                          </span>
                        </button>

                        <div className="compose-right">
                          {showIdeas ? (
                            <details className="ideas-box" data-testid="ideas" open={ideasOpen}>
                              <summary
                                data-testid="ideas-toggle"
                                ref={ideasToggleRef}
                                className={`ideas-summary${hintTargets.has("ideas-toggle") ? " hint-point" : ""}`}
                                aria-controls="tavola-ideas-panel"
                                title="Ideas from the GM fill the box; nothing is sent"
                                onClick={(event) => {
                                  event.preventDefault();
                                  handleIdeasToggleClick();
                                }}
                              >
                                Ideas
                              </summary>
                            </details>
                          ) : null}
                          <div
                            className="intent-switch"
                            role="group"
                            aria-label="Kind of move"
                            ref={intentGroupRef}
                            tabIndex={-1}
                          >
                            <label className={`intent-option${composer.kind === "say" ? " is-active" : ""}`}>
                              <input
                                type="radio"
                                name="tavola-act-kind"
                                value="say"
                                data-testid="composer-kind-say"
                                checked={composer.kind === "say"}
                                disabled={composerLocked || !liveActionReady}
                                onChange={() => onComposerChange((prev) => ({ ...prev, kind: "say" }))}
                              />
                              Say
                            </label>
                            <label className={`intent-option${composer.kind === "do" ? " is-active" : ""}`}>
                              <input
                                type="radio"
                                name="tavola-act-kind"
                                value="do"
                                data-testid="composer-kind-do"
                                checked={composer.kind === "do"}
                                disabled={composerLocked || !liveActionReady}
                                onChange={() => onComposerChange((prev) => ({ ...prev, kind: "do" }))}
                              />
                              Do
                            </label>
                          </div>
                          {isPhoneLayout && !pendingCheck ? (
                            <button
                              type="button"
                              className="dock-collapse mast-btn"
                              data-testid="dock-collapse"
                              aria-label="Collapse writing bar"
                              title="Collapse writing bar"
                              onClick={() => {
                                // Hide lowers the bar and keeps it down until the
                                // player leaves the end and returns.
                                phoneBarStateRef.current = phoneBarReduce({
                                  state: phoneBarStateRef.current,
                                  event: { kind: "hide" },
                                });
                                layoutPhoneBar(true);
                                requestAnimationFrame(() => {
                                  stripWriteRef.current?.focus({ preventScroll: true });
                                });
                              }}
                            >
                              Hide
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <form
                        id="tavola-action-form"
                        noValidate
                        aria-labelledby="tavola-compose-title"
                        onSubmit={(event) => {
                          event.preventDefault();
                          handleSendAction();
                        }}
                      >
                        <span className="sr-only" id="tavola-compose-title">
                          Your action
                        </span>

                        {showIdeas && ideasOpen ? (
                          <div className="ideas-panel" id="tavola-ideas-panel">
                            <p className="ideas-head">
                              Ideas from the GM. Choosing one fills the box; nothing is sent.
                            </p>
                            {headIdeas.length > 0 ? (
                              <ul className="ideas-list" data-testid="ideas-list">
                                {headIdeas.map((suggestion, index) => (
                                  <li key={index}>
                                    <button
                                      type="button"
                                      className="idea-btn"
                                      data-testid={`idea-${index}`}
                                      data-choice-kind={suggestion.kind}
                                      disabled={composerLocked || !liveActionReady}
                                      onClick={() => {
                                        retireHint("ideas");
                                        onFillChoice(suggestion);
                                        // Announce the filled text so a screen
                                        // reader player hears what the box now
                                        // says; nothing is sent. Separate the
                                        // filled text from the trailing
                                        // sentence so an Idea without terminal
                                        // punctuation never reads as a run-on.
                                        const filledText = suggestion.text.trim();
                                        const endsWithTerminal = /[.!?…]["'\u201D\u2019)]?\s*$/u.test(
                                          filledText,
                                        );
                                        onAnnounce(
                                          `The box now says: ${filledText}${endsWithTerminal ? "" : "."} Nothing is sent.`,
                                        );
                                        // Keep the bar open so the filled box
                                        // shows; no textarea focus, so no
                                        // keyboard opens.
                                        if (isPhoneLayout) {
                                          pinPhoneBarOpen();
                                        }
                                      }}
                                    >
                                      <span className="idea-kind">{choiceKindLabel(suggestion.kind)}</span>
                                      <span>{suggestion.text}</span>
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="idea-empty" data-testid="ideas-empty">
                                No ideas were offered.
                              </p>
                            )}
                            {recordsFailure && onRetryRecords && headTurnId && recordsRecoveryEligible ? (
                              <div className="records-recovery" data-testid="records-recovery">
                                {!recordsRecoveryConfirmOpen ? (
                                  <button
                                    type="button"
                                    data-testid="records-recovery-open"
                                    disabled={composerLocked || !liveActionReady}
                                    onClick={() => setRecordsRecoveryConfirmOpen(true)}
                                  >
                                    Try again
                                  </button>
                                ) : (
                                  <div
                                    className="records-recovery-confirm"
                                    data-testid="records-recovery-confirm"
                                  >
                                    <p>
                                      The GM could not refresh ideas. Try again creates a new version of this
                                      turn.
                                    </p>
                                    <div className="tavola-actions">
                                      <button
                                        type="button"
                                        className="tavola-primary"
                                        data-testid="records-recovery-confirm-button"
                                        disabled={composerLocked || !liveActionReady}
                                        onClick={() => {
                                          setRecordsRecoveryConfirmOpen(false);
                                          onRetryRecords(headTurnId);
                                        }}
                                      >
                                        Try again
                                      </button>
                                      <button
                                        type="button"
                                        data-testid="records-recovery-cancel"
                                        onClick={() => setRecordsRecoveryConfirmOpen(false)}
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        {liveActionReady ? actOutcomeElement : null}

                        <div className="compose-line">
                          <label className="sr-only" htmlFor="tavola-composer-text">
                            Action text
                          </label>
                          <textarea
                            ref={textareaRef}
                            className={`action-input${hintTargets.has("composer-input") ? " hint-point" : ""}`}
                            id="tavola-composer-text"
                            data-testid="composer-text"
                            value={composer.text}
                            readOnly={!liveActionReady}
                            maxLength={PROBE_LIMITS.actionTextMax}
                            disabled={composerLocked || !liveActionReady}
                            spellCheck={true}
                            placeholder={
                              composer.kind === "say"
                                ? `What does ${playerName.trim() || "your character"} say?`
                                : `What does ${playerName.trim() || "your character"} do?`
                            }
                            onFocus={() => {
                              // On phones only, Ideas collapse when the box
                              // gains focus, so the keyboard and Ideas do not
                              // fill the screen together. The Ideas control
                              // reopens them. Desktop behavior is unchanged.
                              if (isPhoneLayout) setIdeasOpen(false);
                              handleComposerFocus();
                            }}
                            onBlur={handleComposerBlur}
                            onChange={(event) => {
                              const text = event.target.value.slice(0, PROBE_LIMITS.actionTextMax);
                              onComposerChange((prev) => ({ ...prev, text }));
                            }}
                            onKeyDown={(event) => {
                              if (
                                event.key === "Enter" &&
                                (event.ctrlKey || event.metaKey) &&
                                canSend &&
                                liveActionReady
                              ) {
                                event.preventDefault();
                                handleSendAction();
                              }
                            }}
                          />
                          <button
                            type="submit"
                            className={`btn primary compose-send${hintTargets.has("composer-send") ? " hint-point" : ""}`}
                            data-testid="composer-send"
                            disabled={!canSend || !liveActionReady}
                          >
                            {sending ? "Sending..." : "Send"}
                          </button>
                        </div>
                        <div className="compose-foot">
                          <span className="key-hint">Ctrl+Enter to send</span>
                          {!liveActionReady ? (
                            <p className="composer-blocked-line" data-testid="composer-stale-line">
                              Latest turn not loaded yet. Your draft is kept.
                            </p>
                          ) : null}
                          {pendingCheck && !turnJobActive ? (
                            <p className="composer-blocked-line" data-testid="composer-blocked">
                              Resolve the pending check before sending another action.
                            </p>
                          ) : null}
                          {connectionMissing ? (
                            <p className="composer-blocked-line">
                              Choose a Narrator connection in Settings before sending.
                            </p>
                          ) : null}
                        </div>
                      </form>
                    </>
                  ) : null}
                </section>

                {!isPhoneLayout && !notesInDrawer && lookPrefs.playNotes && headTurnView ? (
                  <div className="play-notes-slot">
                    <TurnNotesControl
                      key={headTurnView.id}
                      campaignId={campaignId}
                      turnId={headTurnView.id}
                      onAnnounce={onAnnounce}
                    />
                  </div>
                ) : null}

                <div className="dock-foot">
                  <button
                    type="button"
                    className={`rail-link rail-your-story-btn${hintTargets.has("your-story") ? " hint-point" : ""}`}
                    aria-haspopup="dialog"
                    data-testid="your-story-button"
                    onClick={(event) => openDrawer({ kind: "rail" }, event.currentTarget)}
                  >
                    Your story
                  </button>
                  <button
                    type="button"
                    className={`rail-link${hintTargets.has("story-so-far") ? " hint-point" : ""}`}
                    aria-haspopup="dialog"
                    data-testid="story-so-far-button"
                    onClick={(event) => openStorySoFar(event.currentTarget)}
                  >
                    Story so far
                  </button>
                  <button
                    type="button"
                    className="rail-link"
                    aria-haspopup="dialog"
                    data-testid="lines-button"
                    onClick={(event) => openLinesDrawer(event.currentTarget)}
                  >
                    Lines
                  </button>
                  <button
                    type="button"
                    className={`rail-link${hintTargets.has("marked") ? " hint-point" : ""}`}
                    aria-haspopup="dialog"
                    data-testid="marked-button"
                    onClick={(event) => openMarked(event.currentTarget)}
                  >
                    {markedTurns.length > 0 ? `Marked (${markedTurns.length})` : "Marked"}
                  </button>
                  {isPhoneLayout && lookPrefs.playNotes && headTurnView ? (
                    <button
                      type="button"
                      className="rail-link phone-notes-link"
                      aria-haspopup="dialog"
                      data-testid="phone-notes-button"
                      onClick={(event) =>
                        openDrawer({ kind: "notes", turnId: headTurnView.id }, event.currentTarget)
                      }
                    >
                      Notes
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="play-subview" data-testid="play-subview">
            <div className="subview-head">
              <button
                type="button"
                className="btn secondary"
                data-testid="subview-back"
                onClick={() => handleSubviewChange(PLAY_SUBVIEW_PLAY)}
              >
                Back to the story
              </button>
              <h2 className="subview-title" data-testid="subview-title">
                {subview.kind === "history"
                  ? "History"
                  : subview.kind === "settings"
                    ? "Campaign settings"
                    : subview.kind === "tavola-settings"
                      ? "Tavola settings"
                      : "Records"}
              </h2>
            </div>
            {subview.kind === "records" ? (
              <div
                className="records-switch"
                role="group"
                aria-label="Records sections"
                data-testid="records-switch"
              >
                {RECORDS_SECTIONS.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    className="records-switch-btn"
                    data-testid={`records-${section.id}`}
                    aria-pressed={subview.section === section.id}
                    onClick={() => handleSubviewChange({ kind: "records", section: section.id })}
                  >
                    {section.label}
                  </button>
                ))}
              </div>
            ) : null}
            {subview.kind === "history"
              ? historyContent
              : subview.kind === "settings"
                ? settingsContent
                : subview.kind === "tavola-settings"
                  ? tavaSettingsContent
                  : recordsContent}
          </div>
        )}
      </div>

      {drawerOpen && currentDrawer ? (
        <ModalSurface
          kind="drawer"
          title={drawerTitle()}
          isTop={!lightboxShown && !paintOpen && !autoReviewOpen}
          onClose={closeDrawer}
          beforeBody={
            currentDrawer.kind === "story-so-far" ? (
              <FindBar
                query={findQuery}
                onQueryChange={(next) => {
                  setJumpError(null);
                  setFindQuery(next);
                }}
                onClear={clearFindFilter}
                inputRef={findInputRef}
                isLiveView={isLiveView}
              />
            ) : undefined
          }
          onEscape={currentDrawer.kind === "story-so-far" ? handleStorySoFarEscape : undefined}
          dialogRef={(node) => {
            drawerNodeRef.current = node;
          }}
          testId="play-drawer"
          closeTestId="drawer-close"
        >
          {renderDrawerContent()}
        </ModalSurface>
      ) : null}

      <ArtLightbox
        key={
          lightboxView
            ? `${lightboxView.key}|${lightboxView.imageUrl}|${lightboxView.startUrl ?? ""}`
            : "closed"
        }
        view={lightboxShown ? lightboxView : null}
        isTop={lightboxShown && !paintOpen && !autoReviewOpen}
        onClose={() => setLightboxView(null)}
      />
      {paintTarget ? (
        <PaintDialog
          key={`${paintSession}:${paintTarget.kind}:${paintTarget.turnId}:${paintTarget.kind === "place" ? paintTarget.placeKey : paintTarget.personId}`}
          campaignId={campaignId}
          target={paintTarget}
          revision={detail.revision}
          imageConnectionId={detail.campaign?.imageConnectionId ?? null}
          artEnabled={lookPrefs.art}
          isTop={paintOpen && !autoReviewOpen}
          onClose={() => setPaintTarget(null)}
          onRefresh={refreshPaintingRevision}
          onCommitted={paintingCommitted}
        />
      ) : null}
      {autoReviewOpen && autoState.review && autoReviewTarget ? (
        <PaintDialog
          key={`auto-review:${autoState.review.job.jobId}`}
          campaignId={campaignId}
          target={autoReviewTarget}
          revision={detail.revision}
          imageConnectionId={detail.campaign?.imageConnectionId ?? null}
          artEnabled={lookPrefs.art}
          isTop={autoReviewOpen && paintTarget === null}
          onClose={() => setAutoReviewOpen(false)}
          onRefresh={refreshPaintingRevision}
          onCommitted={paintingCommitted}
          controllerReview={{
            prompt: autoState.review.prompt,
            negativePrompt: autoState.review.negativePrompt,
            portraitsMode: autoPaint.portraitMode.status === "ready" ? autoPaint.portraitMode.mode : "one",
            onConfirm: () => {
              setAutoReviewOpen(false);
              autoController.confirmReview();
            },
            onDecline: () => {
              setAutoReviewOpen(false);
              autoController.declineReview();
            },
          }}
        />
      ) : null}
    </div>
  );
}
