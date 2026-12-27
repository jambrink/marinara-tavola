import { useEffect, useRef, type ReactNode } from "react";
import { activeElementFor, collectVisibleFocusables, tabWrapTarget } from "./modal.ts";

let nextDialogId = 1;

export interface ModalSurfaceProps {
  kind: "drawer" | "lightbox";
  title: string;
  isTop: boolean;
  onClose: () => void;
  children: ReactNode;
  beforeBody?: ReactNode;
  footer?: ReactNode;
  dialogRef?: (node: HTMLElement | null) => void;
  testId?: string;
  closeTestId?: string;
  className?: string;
  bodyClassName?: string;
  onStep?: ((delta: -1 | 1) => void) | undefined;
  onEscape?: (() => boolean) | undefined;
  stageInteractiveClose?: boolean;
}

// Shared modal dialog shell. Initial focus lands on Close. Only the top layer
// handles Escape and Tab; Tab wraps across visible, non-inert controls inside
// the dialog. Focus restoration after inert removal is handled by the owning
// modal controller effect so focus never lands inside an inert subtree.
export function ModalSurface({
  kind,
  title,
  isTop,
  onClose,
  children,
  beforeBody,
  footer,
  dialogRef,
  testId,
  closeTestId,
  className = "",
  bodyClassName,
  onStep,
  onEscape,
}: ModalSurfaceProps) {
  const nodeRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const titleIdRef = useRef<string | null>(null);
  if (!titleIdRef.current) {
    titleIdRef.current = `tavola-dialog-title-${nextDialogId++}`;
  }
  const callbacksRef = useRef({ onClose, onStep, onEscape });
  callbacksRef.current = { onClose, onStep, onEscape };

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialogRef) dialogRef(null);
    };
    // Mount-only: the shell owns this surface for one open lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isTop) return;
    const handler = (event: KeyboardEvent) => {
      const node = nodeRef.current;
      if (!node) return;
      if (event.key === "Escape") {
        if (callbacksRef.current.onEscape?.()) return;
        event.preventDefault();
        event.stopPropagation();
        callbacksRef.current.onClose();
        return;
      }
      if (event.key === "Tab") {
        const focusables = collectVisibleFocusables(node);
        const active = activeElementFor(node) as HTMLElement | null;
        const target = tabWrapTarget(
          focusables,
          active,
          active !== null && node.contains(active),
          event.shiftKey,
          node,
        );
        if (target) {
          event.preventDefault();
          if (target === node) node.focus({ preventScroll: true });
          else target.focus({ preventScroll: true });
        }
        return;
      }
      const step = callbacksRef.current.onStep;
      if (step && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        const active = activeElementFor(node);
        const tag = active?.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select") return;
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [isTop]);

  const classes =
    kind === "drawer" ? `drawer opening ${className}`.trim() : `art-lightbox ${className}`.trim();
  const bodyClass = bodyClassName ?? (kind === "drawer" ? "drawer-body" : "art-lb-content");

  return (
    <>
      {kind === "drawer" ? (
        <div
          className="scrim opening"
          aria-hidden="true"
          data-testid="drawer-scrim"
          onClick={() => {
            if (isTop) onClose();
          }}
        />
      ) : null}
      <section
        className={classes}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleIdRef.current}
        tabIndex={-1}
        data-testid={testId}
        ref={(node) => {
          nodeRef.current = node;
          dialogRef?.(node);
        }}
      >
        <div className={kind === "drawer" ? "drawer-head" : "art-lb-head"}>
          <h2
            className={kind === "drawer" ? undefined : "art-lb-title"}
            id={titleIdRef.current}
            tabIndex={-1}
          >
            {title}
          </h2>
          <button
            type="button"
            className="btn secondary drawer-close"
            data-testid={closeTestId ?? (kind === "drawer" ? "drawer-close" : "lightbox-close")}
            ref={closeRef}
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {kind === "drawer" ? (
          <>
            {beforeBody}
            <div className={bodyClass}>{children}</div>
          </>
        ) : (
          children
        )}
        {footer}
      </section>
    </>
  );
}
