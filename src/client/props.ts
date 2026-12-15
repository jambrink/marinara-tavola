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
