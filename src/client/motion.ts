import type { HostUiStoreLike } from "./props.ts";
import type { MotionPreference } from "./preferences.ts";

// Reduced motion resolution and live input subscriptions. Pure module: no DOM,
// no React, no localStorage. Match Marinara ORs Marinara's live
// reduceAmbientEffects flag with the device prefers-reduced-motion query. When
// the host store or boolean field is unavailable (null), only the device query
// is used. On forces reduction in Tavola. There is no Off setting.

export const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

export interface MotionInputsSnapshot {
  hostReduce: boolean | null;
  deviceReduce: boolean;
}

export function readDeviceReducedMotion(mediaQuery: MediaQueryListLike | null): boolean {
  if (!mediaQuery) return false;
  try {
    return Boolean(mediaQuery.matches);
  } catch {
    return false;
  }
}

export function readMotionInputsSnapshot(
  store: HostUiStoreLike | null,
  mediaQuery: MediaQueryListLike | null,
): MotionInputsSnapshot {
  return {
    hostReduce: store ? store.readReduceAmbientEffects() : null,
    deviceReduce: readDeviceReducedMotion(mediaQuery),
  };
}

export function resolveReducedMotion(
  motion: MotionPreference,
  hostReduce: boolean | null,
  deviceReduce: boolean,
): boolean {
  if (motion === "on") return true;
  return hostReduce === true || deviceReduce === true;
}

// Subscribes to both live sources and returns one cleanup that unsubscribes both.
// Safe against throwing subscribe/unsubscribe implementations.
export function subscribeMotionInputs(options: {
  store: HostUiStoreLike | null;
  mediaQuery: MediaQueryListLike | null;
  onChange: () => void;
}): () => void {
  const cleanups: Array<() => void> = [];
  if (options.store) {
    const store = options.store;
    cleanups.push(
      store.subscribe(() => {
        options.onChange();
      }),
    );
  }
  const mq = options.mediaQuery;
  if (mq) {
    const handler = () => options.onChange();
    try {
      if (typeof mq.addEventListener === "function" && typeof mq.removeEventListener === "function") {
        mq.addEventListener("change", handler);
        cleanups.push(() => {
          try {
            mq.removeEventListener?.("change", handler);
          } catch {
            // Ignore teardown faults.
          }
        });
      } else if (typeof mq.addListener === "function" && typeof mq.removeListener === "function") {
        mq.addListener(handler);
        cleanups.push(() => {
          try {
            mq.removeListener?.(handler);
          } catch {
            // Ignore teardown faults.
          }
        });
      }
    } catch {
      // Media query subscription is best effort. Initial read still applies.
    }
  }
  return () => {
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // Ignore teardown faults.
      }
    }
  };
}

export function motionHintStatusText(
  motion: MotionPreference,
  hostReduce: boolean | null,
  deviceReduce: boolean,
): string {
  if (motion === "on") return "On for Tavola, whatever Marinara says.";
  const nowOn = hostReduce === true || deviceReduce;
  if (hostReduce === null) {
    return `Now ${nowOn ? "on" : "off"}, from your device setting. Marinara's motion setting is not available here.`;
  }
  if (hostReduce) return "Now on, from Marinara's Reduce motion and effects.";
  if (deviceReduce) return "Now on, from your device's reduced motion setting.";
  return "Now off. Marinara and your device do not ask for reduced motion.";
}
