import { useCallback, useEffect, useRef, useState } from "react";
import { getArtAuto, getTavolaSettings } from "../api.ts";
import { readHostUiStore } from "../props.ts";
import { AutomaticPaintController } from "./auto-controller.ts";
import { createAutoControllerDeps, realAutoRootApi } from "./auto-deps.ts";
import { readEngineImageCompatibility } from "./engine-image.ts";
import { readPortraitMode, type PortraitModeGate } from "./person-paint-run.ts";
import type { ArtAutoView } from "../api.ts";

// Campaign-root wiring for the headless automatic-painting controller (item 2,
// checkpoint C3b). One controller instance per mounted PlayView (keyed by
// campaign id, so a campaign switch remounts and disposes it), with every
// dependency bound to that same campaign. The root owns the art-auto document
// read state, the Tavola Portraits gate read, the Engine compatibility read,
// and the host review-preference subscription; the reader view pushes the
// context and renders the status. The dependency builder lives in auto-deps.ts
// so it stays unit-testable without React.

export interface AutoPaintRootValue {
  controller: AutomaticPaintController;
  artAuto: ArtAutoView | null;
  artAutoStatus: "loading" | "ready" | "error";
  refreshArtAuto: () => Promise<ArtAutoView | null>;
  /** Reports a successful art-auto write from a settings surface so the root
   *  state (and every later context push) stays current. */
  setArtAutoView: (view: ArtAutoView) => void;
  portraitMode: PortraitModeGate;
  engineCompatible: boolean;
  reviewBeforeSend: boolean;
}

// The campaign-root hook. PlayView mounts it once per campaign (the view is
// keyed by campaign id); unmount detaches the controller, which lets an
// in-flight paid generation or commit finish through the campaign-bound server
// path before final disposal, and disposes immediately for non-paid states.
export function useAutoPaintRoot(
  campaignId: string,
  options: {
    /** The campaign's saved Image connection id; a change re-reads art-auto so
     *  a server-side stop clearing after a connection save is observed. */
    imageConnectionId: string | null;
    /** Whether the Tavola settings subview is open; closing it re-reads the
     *  Portraits gate because the player may have changed the default there. */
    tavaSettingsSubviewOpen: boolean;
  },
): AutoPaintRootValue {
  const [artAuto, setArtAuto] = useState<ArtAutoView | null>(null);
  const [artAutoStatus, setArtAutoStatus] = useState<"loading" | "ready" | "error">("loading");
  const onArtAuto = useCallback((view: ArtAutoView | null) => {
    setArtAuto(view);
    if (view !== null) setArtAutoStatus("ready");
  }, []);

  const [controller] = useState(
    () =>
      new AutomaticPaintController(
        campaignId,
        createAutoControllerDeps(campaignId, realAutoRootApi, { onArtAuto }),
      ),
  );
  useEffect(() => () => controller.detach(), [controller]);

  const refreshArtAuto = useCallback(async (): Promise<ArtAutoView | null> => {
    try {
      const view = await getArtAuto(campaignId);
      setArtAuto(view);
      setArtAutoStatus("ready");
      return view;
    } catch {
      // Fail closed: an unreadable document means no automatic work.
      setArtAuto(null);
      setArtAutoStatus("error");
      return null;
    }
  }, [campaignId]);

  // Initial read, plus a re-read whenever the Image connection id changes (a
  // different connection save clears a stopped record server-side).
  const lastConnectionRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastConnectionRef.current === options.imageConnectionId) return;
    lastConnectionRef.current = options.imageConnectionId;
    void refreshArtAuto();
  }, [options.imageConnectionId, refreshArtAuto]);

  // The Tavola Portraits gate, read fail closed. Person targets wait for a
  // ready read; place targets never read this gate.
  const [portraitMode, setPortraitMode] = useState<PortraitModeGate>({ status: "loading" });
  const portraitActiveRef = useRef(true);
  useEffect(() => {
    portraitActiveRef.current = true;
    return () => {
      portraitActiveRef.current = false;
    };
  }, []);
  const readPortraits = useCallback(() => {
    void readPortraitMode(
      () => getTavolaSettings(),
      () => portraitActiveRef.current,
      (gate) => {
        if (portraitActiveRef.current) setPortraitMode(gate);
      },
    );
  }, []);
  useEffect(() => {
    readPortraits();
  }, [readPortraits]);
  const prevTavaOpenRef = useRef(options.tavaSettingsSubviewOpen);
  useEffect(() => {
    const wasOpen = prevTavaOpenRef.current;
    prevTavaOpenRef.current = options.tavaSettingsSubviewOpen;
    if (wasOpen && !options.tavaSettingsSubviewOpen) readPortraits();
  }, [options.tavaSettingsSubviewOpen, readPortraits]);

  // The Engine 2.5.4+ gate, read once and fail closed.
  const [engineCompatible, setEngineCompatible] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void readEngineImageCompatibility().then((ok) => {
      if (!cancelled) setEngineCompatible(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The host prompt-review preference, subscribed like the Paint dialog does.
  const [reviewBeforeSend, setReviewBeforeSend] = useState(() => {
    const store = readHostUiStore();
    return store ? store.readReviewImagePromptsBeforeSend() : false;
  });
  useEffect(() => {
    const store = readHostUiStore();
    if (!store) return;
    const update = () => setReviewBeforeSend(store.readReviewImagePromptsBeforeSend());
    update();
    return store.subscribe(update);
  }, []);

  return {
    controller,
    artAuto,
    artAutoStatus,
    refreshArtAuto,
    setArtAutoView: onArtAuto,
    portraitMode,
    engineCompatible,
    reviewBeforeSend,
  };
}
