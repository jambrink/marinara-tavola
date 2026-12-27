import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { PROBE_LIMITS } from "../../core/limits.ts";
import { CHAPTER_CARD_STORY_CONTINUE_TEXT, CHAPTER_CARD_STORY_END_LABEL } from "../../core/arcs.ts";
import {
  getReader,
  toMappedError,
  type CampaignDetailResponse,
  type OpeningJobView,
  type TurnView,
} from "../api.ts";
import {
  choiceKindLabel,
  ideaChips,
  ideasControlVisible,
  jobCancelAvailable,
  planOutputExhaustedNotice,
  recordsCorrectionTarget,
  recordsFailureNotice,
  RECORDS_FAILURE_NOTICE_CODE,
  type ComposerDraftState,
} from "../pure.ts";
import type { MappedError } from "../pure.ts";
import type { PublicCheckView } from "../../core/check.ts";
import { ArtLightbox, type ArtLightboxView } from "../art/art-lightbox.tsx";
import { SlimCheckBar, PendingCheckPanel } from "../checks/pending-check.tsx";
import { RollResultBand, RollStamp } from "../checks/roll-result.tsx";
import { ModalSurface } from "../ui/modal-surface.tsx";
import { useOverlayInert } from "../ui/use-overlay-inert.ts";
import {
  buildChapterPages,
  buildRailModel,
  flattenReaderChunks,
  pageNavigationAnnouncement,
  chapterAdvanceAnnouncement,
  partLabel,
  pagesMarkdown,
  chapterMarkdown,
  readerDueLine,
  resultAnnouncementForTurn,
  slugForFile,
  timeLabel,
  turnChapterRef,
  turnPlainText,
  placeRunsForTurns,
  turnMetaKindLabel,
  type TurnChapterRef,
  type ReaderChapterPage,
} from "../reader/model.ts";
import type { ReaderPage, ReaderTurnView } from "../reader/types.ts";
import { copyTextToClipboard, downloadMarkdownFile } from "../reader/export-file.ts";
import {
  deriveHourTone,
  parseThemePreference,
  resolveThemeMode,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "../reader/tone.ts";
import { TurnNotesControl } from "./turn-notes.tsx";
import { SpeakerLabelStatus, StoryProse, type StoryProseSpeakerLabels } from "./shared.tsx";
import { WaitingDetails } from "./waiting-details.tsx";
import type { CampaignTab } from "./campaign.tsx";
import {
  HereNowDrawerBody,
  LookDrawerBody,
  PersonDrawerBody,
  PinnedNotesForTurn,
  RailBook,
  SceneHeadingView,
  StorySoFarDrawerBody,
} from "./play-drawers.tsx";

export type PlaySectionTab = CampaignTab | "play" | "history" | "settings";

export const PLAY_SECTION_TABS: ReadonlyArray<{ id: PlaySectionTab; label: string }> = [
  { id: "play", label: "Play" },
  { id: "people", label: "People" },
  { id: "quests", label: "Quests" },
  { id: "world", label: "World" },
  { id: "facts", label: "Facts" },
  { id: "history", label: "History" },
  { id: "settings", label: "Settings" },
];

type DrawerEntry =
  | { kind: "here"; turnId: string }
  | { kind: "person"; turnId: string; personId: string }
  | { kind: "story-so-far" }
  | { kind: "rail" }
  | { kind: "look" }
  | { kind: "notes"; turnId: string };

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
  campaignTab: PlaySectionTab;
  onCampaignTabChange: (tab: PlaySectionTab) => void;
  onBack: () => void;
  onAnnounce: (message: string) => void;
  nonPlayContent: ReactNode;
  historyEpoch: number;
  speakerProseLabels: StoryProseSpeakerLabels | null;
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
  onComposerChange: (next: ComposerDraftState) => void;
  onSend: () => void;
  onResolve: (kind: "roll" | "back_off", checkId: string) => void;
  onCancelJob: () => void;
  onPollRetry: () => void;
  onFillChoice: (choice: { kind: string; text: string }) => void;
  actOutcomeElement: ReactNode;
  regenerateProgressElement: ReactNode;
  playChecking: boolean;
}

function turnDomId(id: string): string {
  return `turn-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function canReceiveFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest("[inert]")) return false;
  return el.getClientRects().length > 0;
}

function readStoredTheme(): ThemePreference {
  try {
    return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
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
    campaignTab,
    onCampaignTabChange,
    onBack,
    onAnnounce,
    nonPlayContent,
    historyEpoch,
    speakerProseLabels,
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
    regenerateProgressElement,
    playChecking,
  } = props;

  const headTurnView: TurnView | null = detail.headTurn;
  const headTurnId = detail.progress?.headTurnId ?? null;
  const headRequestId = detail.progress?.headRequestId ?? null;
  const campaignTitle = detail.campaign?.title ?? "Tavola";
  const playerName = detail.campaign?.playerName ?? "";

  const [chunks, setChunks] = useState<ReaderPage[]>([]);
  const [readerLoading, setReaderLoading] = useState(true);
  const [readerLoadingEarlier, setReaderLoadingEarlier] = useState(false);
  const [readerError, setReaderError] = useState<MappedError | null>(null);
  const [readerAttempt, setReaderAttempt] = useState(0);
  const [selectedPageKey, setSelectedPageKey] = useState<string | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const requestedCursorsRef = useRef<Set<string>>(new Set());

  const [themePref, setThemePref] = useState<ThemePreference>(readStoredTheme);
  const [systemLight, setSystemLight] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
      : false,
  );
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const resolvedTheme = resolveThemeMode(themePref, systemLight);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const lightMq = window.matchMedia("(prefers-color-scheme: light)");
    const motionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onLight = () => setSystemLight(lightMq.matches);
    const onMotion = () => setReducedMotion(motionMq.matches);
    lightMq.addEventListener?.("change", onLight);
    motionMq.addEventListener?.("change", onMotion);
    return () => {
      lightMq.removeEventListener?.("change", onLight);
      motionMq.removeEventListener?.("change", onMotion);
    };
  }, []);

  const chooseTheme = (pref: ThemePreference) => {
    setThemePref(pref);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // Device storage can be blocked; the in-memory theme still applies.
    }
  };

  // Reader fetch: pinned to head Turn id without moving head.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setReaderLoading(true);
    setReaderError(null);
    const params = headTurnId ? { tipTurnId: headTurnId } : {};
    getReader(campaignId, params, controller.signal)
      .then((page) => {
        if (cancelled || controller.signal.aborted) return;
        setChunks([page]);
        setSelectedPageKey(null);
        setReaderLoading(false);
        requestedCursorsRef.current = new Set();
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setReaderError(toMappedError(error));
        setReaderLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [campaignId, headTurnId, headRequestId, historyEpoch, readerAttempt]);

  const allTurns = useMemo(() => flattenReaderChunks(chunks), [chunks]);
  const pages = useMemo(() => buildChapterPages(chunks), [chunks]);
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
  const latestReaderTurn = livePage?.turns[livePage.turns.length - 1] ?? null;
  const oldestCursor = chunks[chunks.length - 1]?.before ?? null;
  const hasOlderUnloaded = oldestCursor !== null;

  const loadEarlier = useCallback(async (): Promise<void> => {
    if (oldestCursor === null || readerLoadingEarlier) return;
    if (requestedCursorsRef.current.has(oldestCursor)) return;
    requestedCursorsRef.current.add(oldestCursor);
    const tip = chunks[0]?.tipTurnId ?? headTurnId;
    setReaderLoadingEarlier(true);
    setReaderError(null);
    try {
      const params: { tipTurnId?: string; before: string } = { before: oldestCursor };
      if (tip) params.tipTurnId = tip;
      const page = await getReader(campaignId, params);
      setChunks((previous) => {
        const exists = previous.some(
          (entry) => entry.before === page.before && entry.turns[0]?.id === page.turns[0]?.id,
        );
        return exists ? previous : [...previous, page];
      });
    } catch (error: unknown) {
      requestedCursorsRef.current.delete(oldestCursor);
      setReaderError(toMappedError(error));
    } finally {
      setReaderLoadingEarlier(false);
    }
  }, [campaignId, chunks, headTurnId, oldestCursor, readerLoadingEarlier]);

  // Drawers, lightbox, and focus/inert stack.
  const [drawerStack, setDrawerStack] = useState<DrawerEntry[]>([]);
  const currentDrawer = drawerStack[drawerStack.length - 1] ?? null;
  const drawerOpen = currentDrawer !== null;
  const [lightboxView, setLightboxView] = useState<ArtLightboxView | null>(null);
  const lightboxOpen = lightboxView !== null;
  const [notesDrawerTurnId, setNotesDrawerTurnId] = useState<string | null>(null);

  const layoutRef = useRef<HTMLDivElement | null>(null);
  const drawerNodeRef = useRef<HTMLElement | null>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);
  const hereBarRef = useRef<HTMLButtonElement | null>(null);

  const inertFlags = useOverlayInert({
    drawerOpen,
    lightboxOpen,
    layoutRef,
    drawerRef: drawerNodeRef,
    drawerTriggerRef,
    lightboxTriggerRef,
    fallbackRef: hereBarRef,
  });

  // Keep focus inside the drawer when navigating its internal stack.
  const drawerDepthRef = useRef(0);
  useEffect(() => {
    if (
      drawerOpen &&
      drawerStack.length !== drawerDepthRef.current &&
      drawerDepthRef.current > 0 &&
      !lightboxOpen
    ) {
      const closeButton = drawerNodeRef.current?.querySelector<HTMLButtonElement>(
        '[data-testid="drawer-close"]',
      );
      closeButton?.focus({ preventScroll: true });
    }
    drawerDepthRef.current = drawerStack.length;
  }, [drawerOpen, drawerStack.length, lightboxOpen]);

  const openDrawer = (entry: DrawerEntry, trigger: HTMLElement | null) => {
    if (!drawerOpen) drawerTriggerRef.current = trigger;
    setDrawerStack((previous) => [...previous, entry]);
  };
  const closeDrawer = () => {
    setNotesDrawerTurnId(null);
    setDrawerStack([]);
  };
  const popDrawer = () => {
    setDrawerStack((previous) => previous.slice(0, -1));
  };

  // Close stale per-Turn drawers if a head update removes their Turn from view.
  useEffect(() => {
    if (currentDrawer?.kind === "notes" && notesDrawerTurnId !== currentDrawer.turnId) {
      setNotesDrawerTurnId(currentDrawer.turnId);
    }
  }, [currentDrawer, notesDrawerTurnId]);

  // Refs for scroll/slim bar/check placement.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const checkPanelRef = useRef<HTMLElement | null>(null);
  const checkRollButtonRef = useRef<HTMLButtonElement | null>(null);
  const [slimState, setSlimState] = useState({ visible: false, compact: false, quiet: false });
  const [shellHeight, setShellHeight] = useState<number | null>(null);

  const measureViewportHeight = useCallback(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const rect = host?.getBoundingClientRect();
    const top = rect && rect.height > 0 ? Math.max(0, Math.min(window.innerHeight, rect.top)) : 0;
    setShellHeight(Math.max(420, Math.round(window.innerHeight - top - 12)));
  }, []);

  useEffect(() => {
    measureViewportHeight();
    window.addEventListener("resize", measureViewportHeight);
    return () => window.removeEventListener("resize", measureViewportHeight);
  }, [measureViewportHeight, campaignTab]);

  const measureScrollState = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const sr = scroller.getBoundingClientRect();
    if (sr.height <= 0) return;

    const articles = Array.from(scroller.querySelectorAll<HTMLElement>("article[data-turn-id]"));
    if (articles.length > 0) {
      const lineY = sr.top + sr.height * 0.35;
      let chosen = articles[0] ?? null;
      for (const article of articles) {
        if (article.getBoundingClientRect().top <= lineY) chosen = article;
        else break;
      }
      const nextId = chosen?.getAttribute("data-turn-id") ?? null;
      setActiveTurnId((previous) => (previous === nextId ? previous : nextId));
    }

    if (!pendingCheck || !isLiveView || campaignTab !== "play") {
      setSlimState((previous) =>
        previous.visible || previous.quiet ? { visible: false, compact: false, quiet: false } : previous,
      );
      return;
    }
    const cb = checkPanelRef.current;
    const dockTop = dockRef.current?.getBoundingClientRect().top ?? sr.bottom;
    const r = cb?.getBoundingClientRect();
    const visiblePx = r ? Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top) : 0;
    const outOfView = !r || !(visiblePx >= Math.min(r.height, sr.height) * 0.55 && r.bottom > sr.top + 40);
    const rowHidden = checkRollButtonRef.current
      ? checkRollButtonRef.current.getBoundingClientRect().bottom > Math.min(sr.bottom, dockTop) - 2
      : false;
    const visible = Boolean(r) && (outOfView || rowHidden);
    const quiet = r !== undefined && visiblePx >= Math.min(r.height, sr.height) * 0.3;
    setSlimState((previous) =>
      previous.visible === visible && previous.compact === !outOfView && previous.quiet === quiet
        ? previous
        : { visible, compact: !outOfView, quiet },
    );
  }, [campaignTab, isLiveView, pendingCheck]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || campaignTab !== "play") return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measureScrollState);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => onScroll()) : null;
    observer?.observe(scroller);
    measureScrollState();
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [campaignTab, currentPage?.key, isLiveView, measureScrollState, chunks.length]);

  // Initial placement and new-turn framing.
  const initialFramedRef = useRef<string | null>(null);
  const previousLatestIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (campaignTab !== "play" || !currentPage || currentPage.turns.length === 0) return;
    const lastTurn = currentPage.turns[currentPage.turns.length - 1];
    if (!lastTurn) return;
    const scroller = scrollRef.current;
    if (!scroller) return;

    if (initialFramedRef.current === null && !readerLoading) {
      initialFramedRef.current = `${currentPage.key}:${lastTurn.id}`;
      previousLatestIdRef.current = lastTurn.id;
      const raf = requestAnimationFrame(() => {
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
      });
      return () => cancelAnimationFrame(raf);
    }

    if (previousLatestIdRef.current !== lastTurn.id && isLiveView) {
      const wasNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 560;
      previousLatestIdRef.current = lastTurn.id;
      if (wasNearBottom && !drawerOpen) {
        const raf = requestAnimationFrame(() => {
          const article = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(lastTurn.id)}"]`);
          if (article) {
            const sr = scroller.getBoundingClientRect();
            const r = article.getBoundingClientRect();
            scroller.scrollTop = Math.max(0, scroller.scrollTop + (r.top - sr.top) - 18);
          }
        });
        return () => cancelAnimationFrame(raf);
      }
    }
  }, [campaignTab, currentPage, isLiveView, readerLoading, reducedMotion, drawerOpen, measureScrollState]);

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
    const result = resultAnnouncementForTurn(latest, allTurns);
    const chapter = chapterAdvanceAnnouncement(turnChapterRef(latest), previousChapter);
    const combined = [result, chapter].filter((part): part is string => Boolean(part)).join(" ");
    if (combined) onAnnounce(combined);
  }, [allTurns, headTurnId, onAnnounce]);

  const selectPage = (key: string, toLiveOverride?: boolean) => {
    if (!livePage) return;
    const targetIndex = pages.findIndex((page) => page.key === key);
    if (targetIndex < 0) return;
    const target = pages[targetIndex];
    if (!target) return;
    const toLive = toLiveOverride ?? target.key === livePage.key;
    setSelectedPageKey(toLive ? null : target.key);
    setActiveTurnId(toLive ? (latestReaderTurn?.id ?? null) : (target.turns[0]?.id ?? null));
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      scrollRef.current?.focus({ preventScroll: true });
    });
    onAnnounce(pageNavigationAnnouncement(target, { toLive, reducedMotion }));
  };

  const jumpToTurnOnScreen = (turnId: string) => {
    const targetId = turnId;
    const doJump = () => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const target = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(targetId)}"]`);
      if (!target) return;
      const sr = scroller.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      scroller.scrollTo({
        top: Math.max(0, scroller.scrollTop + (r.top - sr.top) - 24),
        behavior: reducedMotion ? "auto" : "smooth",
      });
      setActiveTurnId(targetId);
    };
    requestAnimationFrame(doJump);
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
    openDrawer({ kind: "here", turnId }, trigger);
  };

  const openPersonFromHere = (turnId: string, personId: string, trigger: HTMLButtonElement) => {
    openDrawer({ kind: "person", turnId, personId }, trigger);
  };

  const [ideasOpen, setIdeasOpen] = useState(false);
  const showIdeas =
    isLiveView &&
    headTurnView !== null &&
    ideasControlVisible({ turnKind: headTurnView.kind, pendingCheckPresent: pendingCheck !== null });
  const headIdeas = headTurnView ? ideaChips(headTurnView.suggestions) : [];
  const recordsFailure = headTurnView ? recordsFailureNotice(headTurnView.notices) : null;
  const recordsCorrectionTab = recordsCorrectionTarget(headTurnView?.stateAfter);
  const planOutputExhausted = planOutputExhaustedNotice(headTurnView?.stateAfter);

  const ambientTurn =
    currentPage?.turns.find((turn) => turn.id === activeTurnId) ??
    (isLiveView
      ? (currentPage?.turns[currentPage.turns.length - 1] ?? null)
      : (currentPage?.turns[0] ?? null));
  const tone = useMemo(
    () => deriveHourTone(resolvedTheme, ambientTurn?.scene.time.part ?? "evening"),
    [resolvedTheme, ambientTurn?.scene.time.part],
  );
  const themeVars = tone.vars as unknown as CSSProperties;
  const rail = useMemo(() => buildRailModel(pages, currentPage?.key ?? null), [pages, currentPage?.key]);

  const sceneBarTurn = ambientTurn ?? latestReaderTurn;
  const sceneNames = sceneBarTurn ? sceneBarTurn.hereNow.people.map((p) => p.label) : [];
  const railPlaces = currentPage ? placeRunsForTurns(currentPage.turns) : [];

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
          return herePerson ? (
            <button
              type="button"
              className="presence-chip"
              key={`${pos.kind}:${pos.npcId}:${index}`}
              aria-haspopup="dialog"
              onClick={(event) => openPersonFromHere(turn.id, pos.npcId, event.currentTarget)}
            >
              <span className="presence-name">{pos.label}</span>
            </button>
          ) : (
            <span className="presence-chip presence-static" key={`${pos.kind}:${pos.npcId}:${index}`}>
              <span className="presence-name">{pos.label}</span>
            </span>
          );
        })}
      </div>
    );
  };

  const renderTurn = (turn: ReaderTurnView, index: number) => {
    const isHeadTurn = Boolean(isLiveView && latestReaderTurn && turn.id === latestReaderTurn.id);
    const useInteractiveSpeaker =
      isHeadTurn &&
      headTurnView !== null &&
      turn.id === headTurnView.id &&
      headTurnView.kind !== "correction";
    const previous = index > 0 ? currentPage?.turns[index - 1] : undefined;
    const showSceneHead = index === 0 || !previous || previous.scene.location !== turn.scene.location;
    const time = timeLabel(turn.scene.time);

    return (
      <Fragment key={turn.id}>
        {showSceneHead ? <SceneHeadingView turn={turn} onOpenHereThen={openHereThen} /> : null}
        <article
          className={`turn${isHeadTurn ? " is-current" : ""}`}
          id={turnDomId(turn.id)}
          data-turn-id={turn.id}
          tabIndex={-1}
          aria-label={`${time}, ${turn.scene.location}`}
        >
          <div className="turn-main">
            <div className={`turn-meta${turn.kind === "roll" ? " is-roll" : ""}`}>
              <span className="turn-label">
                {turnMetaKindLabel(turn)}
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
              </span>
            </div>

            {turn.kind === "roll" ? (
              <RollResultBand
                turn={turn}
                allTurns={allTurns}
                testIdPrefix={isHeadTurn ? "roll" : undefined}
              />
            ) : turn.action ? (
              <>
                {turn.action.kind === "say" ? (
                  <p className="say-line">
                    <span className="say-k">You said</span>{" "}
                    <span className="say-text" data-testid={isHeadTurn ? "turn-say" : undefined}>
                      {`"${turn.action.text}"`}
                    </span>
                    <RollStamp turn={turn} allTurns={allTurns} />
                  </p>
                ) : (
                  <p className="do-line">
                    <span data-testid={isHeadTurn ? "turn-action" : undefined}>
                      <span className="do-k">You do</span>
                      {`: ${turn.action.text}`}
                    </span>
                    <RollStamp turn={turn} allTurns={allTurns} />
                  </p>
                )}
                {turn.roll ? (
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

            {turn.prose.trim().length > 0 ? (
              <div className="prose">
                <StoryProse
                  prose={turn.prose}
                  testId={isHeadTurn ? "story" : undefined}
                  colorQuotes
                  speakerLabels={useInteractiveSpeaker ? speakerProseLabels : null}
                  staticLabels={
                    !useInteractiveSpeaker && turn.speakerLabels.length > 0 ? turn.speakerLabels : null
                  }
                  afterParagraph={(pIndex) => renderAfterParagraph(turn, pIndex)}
                />
              </div>
            ) : null}

            {isHeadTurn && useInteractiveSpeaker ? (
              <SpeakerLabelStatus
                note={speakerStatus.note}
                offersRetry={speakerStatus.offersRetry}
                offersCheckAgain={speakerStatus.offersCheckAgain}
                onRetry={speakerStatus.onRetry}
                onCheckAgain={speakerStatus.onCheckAgain}
                testIdPrefix="play"
              />
            ) : null}

            {isHeadTurn && turn.recap ? (
              <p className="turn-recap-line" data-testid="play-recap" title="Turn recap">
                {turn.recap}
              </p>
            ) : null}

            {isHeadTurn && headTurnView && headTurnView.notices.length > 0 ? (
              <ul className="turn-notice-list" data-testid="notices">
                {headTurnView.notices.map((notice, noticeIndex) => (
                  <li key={`${notice.code}:${noticeIndex}`} data-testid="notice" className="turn-notice-item">
                    <span>{notice.message}</span>
                    {recordsFailure && notice.code === RECORDS_FAILURE_NOTICE_CODE ? (
                      <div className="tavola-actions records-failed-row" data-testid="records-failed-actions">
                        <button
                          type="button"
                          data-testid="records-failed-history"
                          onClick={() => onCampaignTabChange("history")}
                        >
                          History
                        </button>
                        <button
                          type="button"
                          data-testid="records-failed-correct"
                          onClick={() => onCampaignTabChange(recordsCorrectionTab)}
                        >
                          Correct
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}

            {!isHeadTurn ? (
              <div className="turn-notes-foot">
                <button
                  type="button"
                  className="turn-notes-link"
                  aria-haspopup="dialog"
                  onClick={(event) => openDrawer({ kind: "notes", turnId: turn.id }, event.currentTarget)}
                >
                  Turn notes
                </button>
              </div>
            ) : null}
          </div>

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
        </article>
      </Fragment>
    );
  };

  // Drawer content resolution from current loaded reader data only.
  const renderDrawerContent = () => {
    if (!currentDrawer) return null;
    if (currentDrawer.kind === "here") {
      const turn = allTurns.find((entry) => entry.id === currentDrawer.turnId);
      if (!turn) return <p className="drawer-meta">That turn is not loaded on this page.</p>;
      const isNow = Boolean(latestReaderTurn && turn.id === latestReaderTurn.id);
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
          />
        </>
      );
    }
    if (currentDrawer.kind === "person") {
      const turn = allTurns.find((entry) => entry.id === currentDrawer.turnId);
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
          />
        </>
      );
    }
    if (currentDrawer.kind === "story-so-far" && currentPage) {
      const pagesUpTo = pages.slice(0, currentPageIndex + 1);
      return (
        <StorySoFarDrawerBody
          page={currentPage}
          pagesUpToCurrent={pagesUpTo}
          allTurns={allTurns}
          campaignTitle={campaignTitle}
          onJumpTurn={handleJumpTurn}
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
          pageTurns={currentPage?.turns ?? []}
          activeTurnId={activeTurnId}
          onSelectChapter={(key) => {
            closeDrawer();
            selectPage(key);
          }}
          onJumpTurn={onJumpPlaceFromDrawer}
          idPrefix="drawer-rail"
        />
      );
    }
    if (currentDrawer.kind === "look") {
      return (
        <LookDrawerBody themePref={themePref} resolvedTheme={resolvedTheme} onThemeChange={chooseTheme} />
      );
    }
    if (currentDrawer.kind === "notes") {
      return (
        <div className="drawer-notes-slot">
          <p className="drawer-meta">Notes for this turn. Saved on this Turn only.</p>
          {notesDrawerTurnId === currentDrawer.turnId ? (
            <TurnNotesControl
              key={currentDrawer.turnId}
              campaignId={campaignId}
              turnId={currentDrawer.turnId}
              onAnnounce={onAnnounce}
            />
          ) : null}
        </div>
      );
    }
    return null;
  };

  const drawerTitle = () => {
    if (!currentDrawer) return "";
    if (currentDrawer.kind === "here") {
      const turn = allTurns.find((entry) => entry.id === currentDrawer.turnId);
      const isNow = Boolean(turn && latestReaderTurn && turn.id === latestReaderTurn.id);
      return isNow ? "Here & Now" : "Here & Now then";
    }
    if (currentDrawer.kind === "person") {
      const turn = allTurns.find((entry) => entry.id === currentDrawer.turnId);
      const person = turn?.hereNow.people.find((entry) => entry.id === currentDrawer.personId);
      return person?.label ?? "Person";
    }
    if (currentDrawer.kind === "story-so-far") return "Story so far";
    if (currentDrawer.kind === "rail") return "Your story";
    if (currentDrawer.kind === "look") return "Look";
    if (currentDrawer.kind === "notes") return "Turn notes";
    return "";
  };

  const canLoadEarlier = hasOlderUnloaded && !readerLoadingEarlier;
  const isPlayTab = campaignTab === "play";

  const disabledCheckReason = connectionMissing
    ? "Choose a Narrator connection in Settings before resolving the check."
    : resolutionJobActive || sending
      ? "The check is being resolved."
      : null;

  return (
    <div
      className={`play-ui themed ${inertFlags.top ? "has-overlay" : ""}${reducedMotion ? " reduce-motion" : ""}`}
      style={themeVars}
      data-mode={resolvedTheme}
      data-hour={ambientTurn?.scene.time.part ?? "evening"}
      data-art="off"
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
            const root = event.currentTarget.getRootNode();
            const target =
              (pendingCheck && root instanceof ShadowRoot
                ? root.querySelector<HTMLElement>('[data-testid="check-roll"]')
                : null) ??
              (root instanceof ShadowRoot
                ? root.querySelector<HTMLElement>('[data-testid="composer-text"]:not([disabled])')
                : null);
            if (target) target.focus();
            else scrollRef.current?.focus();
          }}
        >
          Skip to your turn
        </a>
      ) : null}

      <div
        className="play-ui-layout"
        ref={layoutRef}
        style={isPlayTab && shellHeight ? { height: shellHeight } : undefined}
      >
        <div className={`bgwrap tone-bg`} aria-hidden="true">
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
              className="campaign-btn"
              aria-haspopup="dialog"
              title="Open Here & Now"
              data-testid="masthead-here-button"
              onClick={(event) => openDrawer({ kind: "here", turnId: sceneBarTurn.id }, event.currentTarget)}
            >
              <strong>{campaignTitle}</strong>
              <span className="mast-sub">
                <span className="mast-time">
                  {sceneBarTurn.scene.location} · {timeLabel(sceneBarTurn.scene.time)}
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
          </div>
        </header>

        <nav className="campaign-tabbar" aria-label="Campaign navigation">
          <button type="button" className="camp-tab camp-back" data-testid="play-back" onClick={onBack}>
            Back to Campaigns
          </button>
          <div
            className="tavola-tabs campaign-tabs"
            role="group"
            aria-label="Campaign sections"
            data-testid="campaign-tabs"
          >
            {PLAY_SECTION_TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="camp-tab"
                data-testid={`tab-${entry.id}`}
                aria-pressed={campaignTab === entry.id}
                onClick={() => onCampaignTabChange(entry.id)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </nav>

        {isPlayTab ? (
          <div
            className={`play-stage-wrap${!isLiveView ? " is-page-mode" : ""}${slimState.quiet && pendingCheck ? " quiet-table" : ""}${reducedMotion ? " reduce-motion" : ""}`}
            data-testid="play-turn"
          >
            <div className="quiet-scrim" aria-hidden="true" />
            <div className="main">
              <nav className="recap" aria-label="Stories, chapters and places">
                <p className="rail-title">Your story</p>
                <RailBook
                  rail={rail}
                  pageTurns={currentPage?.turns ?? []}
                  activeTurnId={activeTurnId}
                  onSelectChapter={(key) => selectPage(key)}
                  onJumpTurn={(turnId) => jumpToTurnOnScreen(turnId)}
                />
                {readerDueLine(latestReaderTurn) && isLiveView ? (
                  <p className="recap-note rail-due-note" data-testid="rail-due-line">
                    {readerDueLine(latestReaderTurn)}
                  </p>
                ) : null}
              </nav>

              <main className={`stage${!isLiveView ? " is-page" : ""}`} aria-label="Story">
                <div
                  className={`scroll${reducedMotion ? "" : " smooth-scroll"}`}
                  id="tavola-story-scroll"
                  ref={scrollRef}
                  tabIndex={0}
                  role="region"
                  aria-label={isLiveView ? "Story text" : "Earlier chapter"}
                  data-testid="story-scroll"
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

                      {currentPage.turns.map((turn, index) => renderTurn(turn, index))}

                      {currentPage.chapterCard ? (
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
                                  onClick={() => onCampaignTabChange("settings")}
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
                            <div className="pending-turn status-block" data-testid="act-running">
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

                          {pendingCheck ? (
                            <div className="hinge-zone" data-testid="hinge-zone">
                              <PendingCheckPanel
                                check={pendingCheck}
                                actionText={
                                  isLiveView && headTurnView
                                    ? (headTurnView.action?.text ??
                                      (typeof headTurnView.checkAction === "string"
                                        ? headTurnView.checkAction
                                        : null))
                                    : null
                                }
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
                                onRoll={() => onResolve("roll", pendingCheck.id)}
                                onBackOff={() => onResolve("back_off", pendingCheck.id)}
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

                {pendingCheck && isLiveView ? (
                  <SlimCheckBar
                    visible={slimState.visible}
                    compact={slimState.compact}
                    check={pendingCheck}
                    running={resolutionJobActive}
                    phaseLabel={job?.phase ? `Writing · ${job.phase}` : "Rolling…"}
                    canCancel={jobCancelAvailable(job)}
                    canResolve={canResolve}
                    onRoll={() => onResolve("roll", pendingCheck.id)}
                    onBackOff={() => onResolve("back_off", pendingCheck.id)}
                    onCancel={onCancelJob}
                  />
                ) : null}
              </main>
            </div>

            <div
              className={`dock${!isLiveView ? " is-page" : ""}${pendingCheck && isLiveView ? " is-check-pending" : ""}`}
              ref={dockRef}
              role="region"
              aria-label="Write your turn"
            >
              <div className="dock-inner">
                <section className="composer-region" aria-label="Your action" data-testid="composer">
                  {!isLiveView ? (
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
                          onClick={backToLive}
                        >
                          Back to where I was
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="now-line">
                        <button
                          type="button"
                          className="hn"
                          aria-haspopup="dialog"
                          aria-label={
                            sceneBarTurn
                              ? `Here and Now: ${sceneBarTurn.scene.location}, ${timeLabel(sceneBarTurn.scene.time)}, ${sceneNames.length ? "with " + sceneNames.join(", ") : "on your own"}. Open`
                              : "Here and Now. Open"
                          }
                          data-testid="here-now-bar"
                          ref={hereBarRef}
                          onClick={(event) =>
                            latestReaderTurn &&
                            openDrawer({ kind: "here", turnId: latestReaderTurn.id }, event.currentTarget)
                          }
                        >
                          <span className="hn-txt">
                            <b>Here &amp; Now</b>
                            {sceneBarTurn ? (
                              <>
                                <span className="hn-where">
                                  <span className="hn-dot"> · </span>
                                  {sceneBarTurn.scene.location}, {partLabel(sceneBarTurn.scene.time.part)}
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
                          <div className="intent-switch" role="group" aria-label="Kind of move">
                            <label className={`intent-option${composer.kind === "say" ? " is-active" : ""}`}>
                              <input
                                type="radio"
                                name="tavola-act-kind"
                                value="say"
                                data-testid="composer-kind-say"
                                checked={composer.kind === "say"}
                                disabled={composerLocked}
                                onChange={() => onComposerChange({ ...composer, kind: "say" })}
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
                                disabled={composerLocked}
                                onChange={() => onComposerChange({ ...composer, kind: "do" })}
                              />
                              Do
                            </label>
                          </div>
                        </div>
                      </div>

                      <form
                        id="tavola-action-form"
                        noValidate
                        aria-labelledby="tavola-compose-title"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (canSend) onSend();
                        }}
                      >
                        <span className="sr-only" id="tavola-compose-title">
                          Your action
                        </span>

                        {showIdeas ? (
                          <details className="ideas-box" data-testid="ideas" open={ideasOpen}>
                            <summary
                              data-testid="ideas-toggle"
                              className="ideas-summary"
                              onClick={(event) => {
                                event.preventDefault();
                                setIdeasOpen((value) => !value);
                              }}
                            >
                              Ideas
                            </summary>
                            <div className="ideas-panel">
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
                                        disabled={composerLocked}
                                        onClick={() => onFillChoice(suggestion)}
                                      >
                                        <span className="idea-kind">{choiceKindLabel(suggestion.kind)}</span>{" "}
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
                            </div>
                          </details>
                        ) : null}

                        {actOutcomeElement}

                        <div className="compose-line">
                          <label className="sr-only" htmlFor="tavola-composer-text">
                            Action text
                          </label>
                          <textarea
                            className="action-input"
                            id="tavola-composer-text"
                            data-testid="composer-text"
                            value={composer.text}
                            maxLength={PROBE_LIMITS.actionTextMax}
                            disabled={composerLocked}
                            spellCheck={true}
                            placeholder={
                              composer.kind === "say"
                                ? `What does ${playerName.trim() || "your character"} say?`
                                : `What does ${playerName.trim() || "your character"} do?`
                            }
                            onChange={(event) =>
                              onComposerChange({
                                ...composer,
                                text: event.target.value.slice(0, PROBE_LIMITS.actionTextMax),
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canSend) {
                                event.preventDefault();
                                onSend();
                              }
                            }}
                          />
                          <button
                            type="submit"
                            className="btn primary compose-send"
                            data-testid="composer-send"
                            disabled={!canSend}
                          >
                            {sending ? "Sending..." : "Send"}
                          </button>
                        </div>
                        <div className="compose-foot">
                          <span className="key-hint">Ctrl+Enter to send</span>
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
                  )}
                </section>

                {notesDrawerTurnId === null ? (
                  <div className="play-notes-slot">
                    {headTurnView ? (
                      <TurnNotesControl
                        key={headTurnView.id}
                        campaignId={campaignId}
                        turnId={headTurnView.id}
                        onAnnounce={onAnnounce}
                      />
                    ) : null}
                  </div>
                ) : null}

                <div className="dock-foot">
                  <button
                    type="button"
                    className="rail-link rail-your-story-btn"
                    aria-haspopup="dialog"
                    data-testid="your-story-button"
                    onClick={(event) => openDrawer({ kind: "rail" }, event.currentTarget)}
                  >
                    Your story
                  </button>
                  <button
                    type="button"
                    className="rail-link"
                    aria-haspopup="dialog"
                    data-testid="story-so-far-button"
                    onClick={(event) => openDrawer({ kind: "story-so-far" }, event.currentTarget)}
                  >
                    Story so far
                  </button>
                  {isLiveView ? (
                    <button
                      type="button"
                      className="rail-link"
                      data-testid="latest-turn-button"
                      onClick={() => {
                        const last = currentPage?.turns[currentPage.turns.length - 1];
                        if (last) jumpToTurnOnScreen(last.id);
                        else scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
                      }}
                    >
                      Latest turn ↓
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="play-subview" data-testid="play-subview">
            {nonPlayContent}
          </div>
        )}
      </div>

      {drawerOpen && currentDrawer ? (
        <ModalSurface
          kind="drawer"
          title={drawerTitle()}
          isTop={!lightboxOpen}
          onClose={closeDrawer}
          dialogRef={(node) => {
            drawerNodeRef.current = node;
          }}
          testId="play-drawer"
          closeTestId="drawer-close"
        >
          {renderDrawerContent()}
        </ModalSurface>
      ) : null}

      <ArtLightbox view={lightboxView} isTop={lightboxOpen} onClose={() => setLightboxView(null)} />
    </div>
  );
}
