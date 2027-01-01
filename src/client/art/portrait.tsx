import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { faceCrop, faceCropAppliesTo, type FaceCropGeometry } from "./face-crop.ts";
import {
  focusLostAfterTriggerUnmount,
  nextAvailableImageUrl,
  normalizeImageCandidates,
  portraitTriggerTabIndex,
  recordFailedImageUrl,
} from "./image-candidates.ts";

export interface SpeakerPortraitShown {
  url: string;
  failed: readonly string[];
}

// Magnifier / expand badge on clickable art triggers (never on plain portraits).
// Decorative and aria-hidden; inline SVG adds no text to the trigger.
export function OpenBadge() {
  return (
    <span className="art-open-badge" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="14" height="14" focusable="false" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
        <path
          d="M15.5 15.5 L21 21"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <path
          d="M8 10.5 L13 10.5 M10.5 8 L10.5 13"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function restoreFallbackFocusIfLost(target: HTMLElement | null): void {
  if (!target) return;
  const root = target.getRootNode();
  const shadowRoot = root instanceof ShadowRoot ? root : null;
  const host = shadowRoot ? shadowRoot.host : null;
  queueMicrotask(() => {
    if (!target.isConnected) return;
    const shadowActive = shadowRoot ? shadowRoot.activeElement : null;
    const documentActive = document.activeElement;
    if (
      focusLostAfterTriggerUnmount({
        shadowActive,
        documentActive,
        body: document.body,
        host,
      })
    ) {
      target.focus({ preventScroll: true });
    }
  });
}

// Inline style that renders a computed face crop inside a fixed, overflow-hidden
// box: the scaled image is absolutely positioned so its top head band fills the
// box. Undefined keeps the stylesheet's plain cover fit.
function faceCropStyle(geometry: FaceCropGeometry | null): CSSProperties | undefined {
  if (!geometry) return undefined;
  return {
    inset: "auto",
    position: "absolute",
    left: `${geometry.leftPx}px`,
    top: `${geometry.topPx}px`,
    width: `${geometry.widthPx}px`,
    height: `${geometry.heightPx}px`,
    maxWidth: "none",
  };
}

// Tracks the loaded image's real natural size and measures the face box, so the
// crop reacts honestly to candidate changes, real image dimensions, and box
// resizes. Returns the geometry for the active URL, or null for the cover fit.
function useFaceCropGeometry(
  activeUrl: string | null,
  cropApplies: boolean,
  getBox: () => HTMLElement | null,
): {
  geometry: FaceCropGeometry | null;
  noteNaturalSize: (url: string, width: number, height: number) => void;
} {
  const naturalRef = useRef<{ url: string; width: number; height: number } | null>(null);
  const [state, setState] = useState<{ url: string; geometry: FaceCropGeometry | null } | null>(null);

  const measure = useCallback(
    (url: string) => {
      const natural = naturalRef.current;
      const box = getBox();
      if (!cropApplies || natural === null || natural.url !== url || box === null) {
        setState({ url, geometry: null });
        return;
      }
      setState({
        url,
        geometry: faceCrop(natural.width, natural.height, {
          width: box.clientWidth,
          height: box.clientHeight,
        }),
      });
    },
    [cropApplies, getBox],
  );

  useEffect(() => {
    if (!cropApplies || activeUrl === null) return;
    const box = getBox();
    if (box === null || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => measure(activeUrl));
    observer.observe(box);
    return () => observer.disconnect();
  }, [cropApplies, activeUrl, measure, getBox]);

  const noteNaturalSize = useCallback(
    (url: string, width: number, height: number) => {
      naturalRef.current = { url, width, height };
      measure(url);
    },
    [measure],
  );

  const geometry = cropApplies && state !== null && state.url === activeUrl ? state.geometry : null;
  return { geometry, noteNaturalSize };
}

// Person/speaker portrait. Renders an <img> for the first untried candidate
// URL and advances on <img> error until no candidate remains. When there is no
// URL, every URL failed, or Art Off unmounts it, it renders nothing at all: no
// placeholder box, no initials, and never an empty figure-open button in tab
// order (the whole button unmounts with the image). Until the current image
// finishes loading, its trigger stays out of Tab order (tabIndex -1). If a
// focused trigger unmounts and focus is lost, focus moves to focusFallbackRef.
export function SpeakerPortrait({
  url,
  urls,
  alt = "",
  onOpen,
  className = "",
  ariaLabel,
  tabIndex,
  focusFallbackRef,
  faceFraming = null,
  insertedFade = false,
  onInsertedFadeDone,
}: {
  url?: string | null;
  urls?: readonly string[] | null;
  alt?: string;
  onOpen?: ((trigger: HTMLButtonElement, shown: SpeakerPortraitShown) => void) | undefined;
  className?: string;
  ariaLabel?: string;
  tabIndex?: number;
  focusFallbackRef?: RefObject<HTMLElement | null> | undefined;
  faceFraming?: "portrait" | "three-quarter" | null;
  /** One-shot completion insertion fade; the parent clears it on animation end. */
  insertedFade?: boolean;
  onInsertedFadeDone?: () => void;
}) {
  const candidates = normalizeImageCandidates(urls, url);
  const signature = candidates.join("\n");
  const [failedState, setFailedState] = useState<{ key: string; failed: string[] }>({
    key: signature,
    failed: [],
  });
  const failed = failedState.key === signature ? failedState.failed : [];
  const activeUrl = nextAvailableImageUrl(candidates, failed);
  const [loadedState, setLoadedState] = useState<{ key: string; url: string } | null>(null);
  const isLoaded =
    activeUrl !== null &&
    loadedState !== null &&
    loadedState.key === signature &&
    loadedState.url === activeUrl;
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const wasFocusedRef = useRef(false);
  const cropApplies = faceCropAppliesTo(faceFraming, candidates, activeUrl);
  const getBox = useCallback(() => boxRef.current, []);
  const { geometry: cropGeometry, noteNaturalSize } = useFaceCropGeometry(activeUrl, cropApplies, getBox);

  useEffect(() => {
    if (activeUrl === null) return;
    const img = buttonRef.current?.querySelector("img") ?? boxRef.current?.querySelector("img") ?? null;
    if (img && img.complete && img.naturalWidth > 0) {
      noteNaturalSize(activeUrl, img.naturalWidth, img.naturalHeight);
      setLoadedState((previous) =>
        previous !== null && previous.key === signature && previous.url === activeUrl
          ? previous
          : { key: signature, url: activeUrl },
      );
    }
  }, [activeUrl, signature, noteNaturalSize]);

  useEffect(() => {
    if (activeUrl === null && wasFocusedRef.current) {
      wasFocusedRef.current = false;
      restoreFallbackFocusIfLost(focusFallbackRef?.current ?? null);
    }
  }, [activeUrl, focusFallbackRef]);

  useEffect(() => {
    return () => {
      if (wasFocusedRef.current) {
        wasFocusedRef.current = false;
        restoreFallbackFocusIfLost(focusFallbackRef?.current ?? null);
      }
    };
  }, [focusFallbackRef]);

  if (!activeUrl) return null;

  const handleImgError = () => {
    setFailedState((previous) => {
      const base = previous.key === signature ? previous.failed : [];
      return {
        key: signature,
        failed: recordFailedImageUrl(base, activeUrl, candidates.length),
      };
    });
  };

  const image = (
    <img
      src={activeUrl}
      alt={alt}
      loading="lazy"
      data-art-image="portrait"
      className={insertedFade ? "art-insert-fade" : undefined}
      style={faceCropStyle(cropGeometry)}
      onAnimationEnd={insertedFade ? onInsertedFadeDone : undefined}
      onLoad={(event) => {
        const node = event.currentTarget;
        if (node.complete && node.naturalWidth > 0) {
          noteNaturalSize(activeUrl, node.naturalWidth, node.naturalHeight);
          setLoadedState({ key: signature, url: activeUrl });
        } else {
          handleImgError();
        }
      }}
      onError={handleImgError}
    />
  );

  if (onOpen) {
    return (
      <button
        type="button"
        className={`figure-open ${className}`.trim()}
        aria-label={ariaLabel ?? (alt || "Open portrait")}
        aria-haspopup="dialog"
        tabIndex={portraitTriggerTabIndex(isLoaded, tabIndex)}
        data-image-loaded={isLoaded ? "true" : "false"}
        ref={buttonRef}
        onFocus={() => {
          wasFocusedRef.current = true;
        }}
        onClick={(event) => onOpen(event.currentTarget, { url: activeUrl, failed: [...failed] })}
      >
        <span className="avatar" ref={boxRef}>
          {image}
        </span>
        <OpenBadge />
      </button>
    );
  }
  return (
    <span className={`avatar ${className}`.trim()} ref={boxRef}>
      {image}
    </span>
  );
}

// Face beside an attributed speaker name line. In read-only mode (History,
// earlier pages without a lightbox handler) it renders as a decorative,
// non-tabbable span. In interactive mode (Play) it renders as a real button
// with class "voice-face figure-open", tabIndex -1 (the keyboard route is the
// name line, then the drawer, then its portrait trigger), and an accessible
// aria-label. It walks candidate URLs on error and renders nothing when none
// remain, so Art Off or all-failed URLs never leave an invisible button in
// tab order.
export function SpeakerFace({
  urls,
  q,
  interactive = false,
  personName = null,
  onOpen,
  faceFraming = null,
}: {
  urls?: readonly string[] | null;
  q?: number;
  interactive?: boolean;
  personName?: string | null;
  onOpen?: ((trigger: HTMLButtonElement, shown: SpeakerPortraitShown) => void) | undefined;
  faceFraming?: "portrait" | "three-quarter" | null;
}) {
  const candidates = normalizeImageCandidates(urls, null);
  const signature = candidates.join("\n");
  const [failedState, setFailedState] = useState<{ key: string; failed: string[] }>({
    key: signature,
    failed: [],
  });
  const failed = failedState.key === signature ? failedState.failed : [];
  const activeUrl = nextAvailableImageUrl(candidates, failed);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLElement | null>(null);
  const wasFocusedRef = useRef(false);
  const cropApplies = faceCropAppliesTo(faceFraming, candidates, activeUrl);
  const getBox = useCallback(() => boxRef.current, []);
  const { geometry: cropGeometry, noteNaturalSize } = useFaceCropGeometry(activeUrl, cropApplies, getBox);

  useEffect(() => {
    if (activeUrl === null && wasFocusedRef.current) {
      wasFocusedRef.current = false;
    }
  }, [activeUrl]);

  // An already-complete cached image may finish loading before the onLoad
  // handler attaches, so measure its real natural size here as well — the same
  // honest complete/naturalWidth path SpeakerPortrait uses. No fixed delay.
  useEffect(() => {
    if (activeUrl === null) return;
    const img = boxRef.current?.querySelector("img") ?? null;
    if (img && img.complete && img.naturalWidth > 0) {
      noteNaturalSize(activeUrl, img.naturalWidth, img.naturalHeight);
    }
  }, [activeUrl, signature, noteNaturalSize]);

  if (!activeUrl) return null;

  const handleImgError = () => {
    setFailedState((previous) => {
      const base = previous.key === signature ? previous.failed : [];
      return {
        key: signature,
        failed: recordFailedImageUrl(base, activeUrl, candidates.length),
      };
    });
  };

  const image = (
    <img
      src={activeUrl}
      alt=""
      aria-hidden="true"
      tabIndex={-1}
      loading="lazy"
      data-art-image="speaker-face"
      style={faceCropStyle(cropGeometry)}
      onLoad={(event) => {
        const node = event.currentTarget;
        if (node.complete && node.naturalWidth > 0) {
          noteNaturalSize(activeUrl, node.naturalWidth, node.naturalHeight);
        } else {
          handleImgError();
        }
      }}
      onError={handleImgError}
    />
  );

  if (interactive && onOpen) {
    const ariaLabel =
      personName !== null && personName.length > 0
        ? `View ${personName}'s portrait`
        : "View speaker's portrait";
    return (
      <button
        type="button"
        className="voice-face figure-open"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        tabIndex={-1}
        data-q={q}
        ref={(node) => {
          buttonRef.current = node;
          boxRef.current = node;
        }}
        onFocus={() => {
          wasFocusedRef.current = true;
        }}
        onClick={(event) => onOpen(event.currentTarget, { url: activeUrl, failed: [...failed] })}
      >
        {image}
      </button>
    );
  }

  return (
    <span
      className="voice-face"
      aria-hidden="true"
      tabIndex={-1}
      data-q={q}
      ref={(node) => {
        boxRef.current = node;
      }}
    >
      {image}
    </span>
  );
}
