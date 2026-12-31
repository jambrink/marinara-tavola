import { useEffect, useRef, useState, type RefObject } from "react";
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
}: {
  url?: string | null;
  urls?: readonly string[] | null;
  alt?: string;
  onOpen?: ((trigger: HTMLButtonElement, shown: SpeakerPortraitShown) => void) | undefined;
  className?: string;
  ariaLabel?: string;
  tabIndex?: number;
  focusFallbackRef?: RefObject<HTMLElement | null> | undefined;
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
  const wasFocusedRef = useRef(false);

  useEffect(() => {
    if (activeUrl === null) return;
    const img = buttonRef.current?.querySelector("img");
    if (img && img.complete && img.naturalWidth > 0) {
      setLoadedState((previous) =>
        previous !== null && previous.key === signature && previous.url === activeUrl
          ? previous
          : { key: signature, url: activeUrl },
      );
    }
  }, [activeUrl, signature]);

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
      onLoad={(event) => {
        const node = event.currentTarget;
        if (node.complete && node.naturalWidth > 0) {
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
        <span className="avatar">{image}</span>
        <OpenBadge />
      </button>
    );
  }
  return <span className={`avatar ${className}`.trim()}>{image}</span>;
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
}: {
  urls?: readonly string[] | null;
  q?: number;
  interactive?: boolean;
  personName?: string | null;
  onOpen?: ((trigger: HTMLButtonElement, shown: SpeakerPortraitShown) => void) | undefined;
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
  const wasFocusedRef = useRef(false);

  useEffect(() => {
    if (activeUrl === null && wasFocusedRef.current) {
      wasFocusedRef.current = false;
    }
  }, [activeUrl]);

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
        ref={buttonRef}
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
    <span className="voice-face" aria-hidden="true" tabIndex={-1} data-q={q}>
      {image}
    </span>
  );
}
