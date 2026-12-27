import { useEffect, useRef, type RefObject } from "react";
import { overlayInertFlags, type OverlayInertFlags } from "./modal.ts";

export interface OverlayInertOptions {
  drawerOpen: boolean;
  lightboxOpen: boolean;
  // Everything non-modal inside the shell.
  layoutRef: RefObject<HTMLElement | null>;
  // The drawer dialog element, if mounted.
  drawerRef: RefObject<HTMLElement | null>;
  // Element outside the modal that opened the drawer.
  drawerTriggerRef: RefObject<HTMLElement | null>;
  // Element that opened the lightbox (usually inside the drawer).
  lightboxTriggerRef: RefObject<HTMLElement | null>;
  // Safe fallback focus target outside modal layers.
  fallbackRef: RefObject<HTMLElement | null>;
}

function focusableNow(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest("[inert]")) return false;
  return el.getClientRects().length > 0;
}

// Applies inert containment for drawer/lightbox layers and restores focus on
// close AFTER inert has been lifted from the focus target:
// - drawer open: background layout inert; drawer interactive
// - lightbox above drawer: background layout AND drawer inert; only lightbox live
// - lightbox closed: focus returns to its trigger (inside the drawer) after
//   drawer inert is removed
// - drawer closed: focus returns to its original trigger after background
//   inert is removed
export function useOverlayInert({
  drawerOpen,
  lightboxOpen,
  layoutRef,
  drawerRef,
  drawerTriggerRef,
  lightboxTriggerRef,
  fallbackRef,
}: OverlayInertOptions): OverlayInertFlags {
  const inertFlags = overlayInertFlags([
    ...(drawerOpen ? (["drawer"] as const) : []),
    ...(lightboxOpen ? (["lightbox"] as const) : []),
  ]);
  const prevDrawerOpenRef = useRef(false);
  const prevLightboxOpenRef = useRef(false);

  useEffect(() => {
    if (layoutRef.current) layoutRef.current.inert = inertFlags.backgroundInert;
    if (drawerRef.current) drawerRef.current.inert = inertFlags.drawerInert;

    if (prevLightboxOpenRef.current && !lightboxOpen) {
      const target = lightboxTriggerRef.current;
      if (focusableNow(target)) {
        target.focus({ preventScroll: true });
      } else {
        const drawerClose = drawerRef.current?.querySelector<HTMLElement>('[data-testid="drawer-close"]');
        if (drawerOpen && focusableNow(drawerClose)) drawerClose.focus({ preventScroll: true });
        else if (focusableNow(fallbackRef.current)) fallbackRef.current.focus({ preventScroll: true });
      }
    }
    if (prevDrawerOpenRef.current && !drawerOpen && !lightboxOpen) {
      const target = drawerTriggerRef.current;
      if (focusableNow(target)) target.focus({ preventScroll: true });
      else if (focusableNow(fallbackRef.current)) fallbackRef.current.focus({ preventScroll: true });
    }
    prevLightboxOpenRef.current = lightboxOpen;
    prevDrawerOpenRef.current = drawerOpen;
  }, [
    inertFlags.backgroundInert,
    inertFlags.drawerInert,
    drawerOpen,
    lightboxOpen,
    layoutRef,
    drawerRef,
    drawerTriggerRef,
    lightboxTriggerRef,
    fallbackRef,
  ]);

  return inertFlags;
}
