import { useEffect, useState, type ReactNode } from "react";
import type { AutomaticPaintController, AutoControllerState, AutoTargetStatus } from "./auto-controller.ts";
import { autoTargetKey } from "./auto-controller.ts";
import { autoStatusLineModel, type AutoStatusAction } from "./auto-plan.ts";

// React adapter for the controller's subscribe/getState seam. The host React
// shim may lack useSyncExternalStore, so a small subscribe/useState adapter
// reads the invalidated snapshot after every emit.
export function useAutoControllerState(controller: AutomaticPaintController): AutoControllerState {
  const [state, setState] = useState<AutoControllerState>(() => controller.getState());
  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe(() => setState(controller.getState()));
  }, [controller]);
  return state;
}

// The quiet status line at one target's existing Paint control. Running shows
// the real per-second elapsed time from the full status record; every other
// state keeps the controller's exact message and bounded detail. The single
// action maps to the exact controller hold through the caller's onAction, which
// also receives the activating element so a dialog opened from the line can
// return focus to it.
export function AutoPaintStatusLine({
  status,
  onAction,
}: {
  status: AutoTargetStatus;
  onAction: (action: AutoStatusAction, trigger: HTMLElement) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const running = status.kind === "running" && status.startedAt !== null;
  useEffect(() => {
    if (!running) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, status.startedAt]);

  const model = autoStatusLineModel(status, nowMs);
  const testId = `auto-paint-status-${autoTargetKey(status.target)}`;
  return (
    <span className="auto-paint-status" data-testid={testId} data-kind={status.kind}>
      {model.action === "open-review" ? (
        <button
          type="button"
          className="auto-paint-status-action"
          data-testid={`${testId}-action`}
          onClick={(event) => onAction(model.action as AutoStatusAction, event.currentTarget)}
        >
          {model.message}
        </button>
      ) : (
        <span data-testid={`${testId}-message`}>{model.message}</span>
      )}
      {model.detail !== null && model.action !== "open-review" ? (
        <span className="auto-paint-status-detail" data-testid={`${testId}-detail`}>
          {" "}
          {model.detail}
        </span>
      ) : null}
      {model.action !== null && model.action !== "open-review" && model.actionLabel !== null ? (
        <button
          type="button"
          className="auto-paint-status-action"
          data-testid={`${testId}-action`}
          onClick={(event) => onAction(model.action as AutoStatusAction, event.currentTarget)}
        >
          {model.actionLabel}
        </button>
      ) : null}
    </span>
  );
}

// Renders the status line for one target key, or null when the controller has
// no status for that target. Keeps the call sites one line each.
export function autoStatusLineFor(
  state: AutoControllerState,
  key: string,
  onAction: (action: AutoStatusAction, trigger: HTMLElement) => void,
): ReactNode {
  const status = state.targetStatuses[key];
  if (!status) return null;
  return <AutoPaintStatusLine status={status} onAction={onAction} />;
}
