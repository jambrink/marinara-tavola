import { useEffect, useState } from "react";
import { readHostUiStore, type HostUiStoreLike } from "./props.ts";
import {
  REDUCED_MOTION_MEDIA_QUERY,
  readMotionInputsSnapshot,
  resolveReducedMotion,
  subscribeMotionInputs,
  type MediaQueryListLike,
  type MotionInputsSnapshot,
} from "./motion.ts";
import type { MotionPreference } from "./preferences.ts";

function deviceMotionQuery(): MediaQueryListLike | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  try {
    return window.matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  } catch {
    return null;
  }
}

export function useReducedMotion(motion: MotionPreference): {
  reducedMotion: boolean;
  hostReduce: boolean | null;
  deviceReduce: boolean;
} {
  const [sources] = useState<{ store: HostUiStoreLike | null; mediaQuery: MediaQueryListLike | null }>(
    () => ({ store: readHostUiStore(), mediaQuery: deviceMotionQuery() }),
  );
  const [snapshot, setSnapshot] = useState<MotionInputsSnapshot>(() =>
    readMotionInputsSnapshot(sources.store, sources.mediaQuery),
  );

  useEffect(() => {
    const update = () => {
      setSnapshot(readMotionInputsSnapshot(sources.store, sources.mediaQuery));
    };
    update();
    return subscribeMotionInputs({
      store: sources.store,
      mediaQuery: sources.mediaQuery,
      onChange: update,
    });
  }, [sources]);

  return {
    reducedMotion: resolveReducedMotion(motion, snapshot.hostReduce, snapshot.deviceReduce),
    hostReduce: snapshot.hostReduce,
    deviceReduce: snapshot.deviceReduce,
  };
}
