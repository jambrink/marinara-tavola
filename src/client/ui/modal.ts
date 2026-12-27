// Focus, Tab containment, and inert rules for drawers and lightboxes.
// Pure logic separated from DOM wiring so unit tests cover wrap decisions and
// nested-layer inert state without a browser, and platform tests exercise the
// real DOM behaviour in Chromium.

export type OverlayKind = "drawer" | "lightbox";

export const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled]):not([type='hidden'])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

export interface FocusableCandidate {
  getClientRects(): { length: number } | unknown[];
}

export function candidateIsVisible(candidate: FocusableCandidate, inertAncestor: boolean): boolean {
  if (inertAncestor) return false;
  const rects = candidate.getClientRects();
  return Boolean(rects && rects.length > 0);
}

// Wrap-only Tab trap: returns an element to focus when Tab would leave the
// visible controls of the modal, or null to let the browser's natural Tab move
// proceed. Focus on a non-focusable heading/container (index -1 inside modal)
// moves forward to the first control and backward to the last.
export function tabWrapTarget<T extends FocusableCandidate>(
  focusables: readonly T[],
  active: T | null,
  activeInsideModal: boolean,
  shiftKey: boolean,
  modalContainer: T,
): T | null {
  if (focusables.length === 0) return modalContainer;
  const first = focusables[0] ?? modalContainer;
  const last = focusables[focusables.length - 1] ?? modalContainer;
  const index = active ? focusables.indexOf(active) : -1;
  if (!activeInsideModal || index === -1) return shiftKey ? last : first;
  if (shiftKey && index === 0) return last;
  if (!shiftKey && index === focusables.length - 1) return first;
  return null;
}

export interface OverlayInertFlags {
  backgroundInert: boolean;
  drawerInert: boolean;
  top: OverlayKind | null;
}

// Stack order is oldest to newest. A lightbox above a drawer keeps background
// inert AND makes the drawer itself inert.
export function overlayInertFlags(stack: readonly OverlayKind[]): OverlayInertFlags {
  const top = stack.length > 0 ? (stack[stack.length - 1] ?? null) : null;
  return {
    backgroundInert: stack.length > 0,
    drawerInert: stack.includes("lightbox"),
    top,
  };
}

export function collectVisibleFocusables(container: ParentNode): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((node) => {
    if (node.closest("[inert]")) return false;
    if (node.getAttribute("aria-hidden") === "true") return false;
    if (node.getClientRects().length === 0) return false;
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
}

// Returns the active element inside the same document or shadow tree.
export function activeElementFor(container: HTMLElement): Element | null {
  const root = container.getRootNode();
  if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
    return root.activeElement;
  }
  if (typeof document !== "undefined") return document.activeElement;
  return null;
}
