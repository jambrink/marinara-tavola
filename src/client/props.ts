export interface PickConnectionOptions {
  kind?: "chat" | "image" | "video" | "audio" | "decision" | "all";
  value?: string | null;
  title?: string;
  defaultLabel?: string;
  includeDefault?: boolean;
  includeLocalSidecar?: boolean;
}

export interface PickConnectionResult {
  status: "selected" | "cancelled";
  value?: string | null;
}

export interface CapabilityUi {
  pickConnection?: (options: PickConnectionOptions) => Promise<PickConnectionResult>;
}

export interface CapabilityLocalization {
  locale?: string;
  direction?: "ltr" | "rtl";
}

export interface BrowserFullscreenControl {
  active: boolean;
  setActive: (active: boolean) => void;
  enterLabel?: string;
  exitLabel?: string;
}

export interface TavolaCapabilityProps {
  packageId?: string;
  view?: string;
  ui?: CapabilityUi;
  localization?: CapabilityLocalization;
  browserFullscreen?: BrowserFullscreenControl;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null;
}

// Read-only structural view of the live host UI store. The host namespace
// globalThis.__MARINARA_HOST__ is available from Capability API 1.341. The ui
// store is a Zustand store function with getState and subscribe methods, and
// ui.reduceAmbientEffects is not pinned in the host contract, so every read is
// checked structurally. This module never reads Engine localStorage and never
// calls a host setter.
export interface HostUiStoreLike {
  readReduceAmbientEffects(): boolean | null;
  readReviewImagePromptsBeforeSend(): boolean;
  subscribe(listener: () => void): () => void;
}

export function readHostUiStore(raw?: unknown): HostUiStoreLike | null {
  const host = raw !== undefined ? raw : (globalThis as { __MARINARA_HOST__?: unknown }).__MARINARA_HOST__;
  if (!isObjectLike(host) || host.version !== 1 || !isObjectLike(host.stores)) return null;
  const uiStore: unknown = host.stores.ui;
  if (!isObjectLike(uiStore)) return null;
  const getState = (uiStore as { getState?: unknown }).getState;
  const subscribe = (uiStore as { subscribe?: unknown }).subscribe;
  if (typeof getState !== "function" || typeof subscribe !== "function") return null;

  return {
    readReduceAmbientEffects(): boolean | null {
      try {
        const state: unknown = (getState as () => unknown).call(uiStore);
        if (!isRecord(state) || typeof state.reduceAmbientEffects !== "boolean") return null;
        return state.reduceAmbientEffects;
      } catch {
        return null;
      }
    },
    readReviewImagePromptsBeforeSend(): boolean {
      try {
        const state: unknown = (getState as () => unknown).call(uiStore);
        return isRecord(state) && state.reviewImagePromptsBeforeSend === true;
      } catch {
        return false;
      }
    },
    subscribe(listener: () => void): () => void {
      let rawUnsubscribe: unknown = null;
      try {
        rawUnsubscribe = (subscribe as (fn: () => void) => unknown).call(uiStore, () => {
          try {
            listener();
          } catch {
            // A listener error never breaks the host store's own subscribers.
          }
        });
      } catch {
        return () => {};
      }
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        if (typeof rawUnsubscribe === "function") {
          try {
            (rawUnsubscribe as () => void)();
          } catch {
            // Teardown must not throw into React cleanup.
          }
        }
      };
    },
  };
}

function readFullscreen(value: unknown): BrowserFullscreenControl | undefined {
  if (!isRecord(value) || typeof value.setActive !== "function") return undefined;
  return {
    active: value.active === true,
    setActive: value.setActive as (active: boolean) => void,
    ...(typeof value.enterLabel === "string" ? { enterLabel: value.enterLabel } : {}),
    ...(typeof value.exitLabel === "string" ? { exitLabel: value.exitLabel } : {}),
  };
}

export function readCapabilityProps(raw: unknown): TavolaCapabilityProps {
  const props = isRecord(raw) ? raw : {};
  const uiRecord = isRecord(props.ui) ? props.ui : {};
  const localizationRecord = isRecord(props.localization) ? props.localization : {};
  const pickConnection =
    typeof uiRecord.pickConnection === "function"
      ? (uiRecord.pickConnection as CapabilityUi["pickConnection"])
      : undefined;
  const locale =
    typeof localizationRecord.locale === "string" && localizationRecord.locale
      ? localizationRecord.locale
      : undefined;
  const direction =
    localizationRecord.direction === "rtl"
      ? "rtl"
      : localizationRecord.direction === "ltr"
        ? "ltr"
        : undefined;
  const browserFullscreen = readFullscreen(props.browserFullscreen);
  return {
    ...(typeof props.packageId === "string" ? { packageId: props.packageId } : {}),
    ...(typeof props.view === "string" ? { view: props.view } : {}),
    ...(pickConnection ? { ui: { pickConnection } } : {}),
    ...(locale || direction
      ? { localization: { ...(locale ? { locale } : {}), ...(direction ? { direction } : {}) } }
      : {}),
    ...(browserFullscreen ? { browserFullscreen } : {}),
  };
}
