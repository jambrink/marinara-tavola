import { useCallback, useEffect, useState } from "react";
import type { TavolaCapabilityProps } from "./props.ts";
import { readSessionValue, writeSessionValue } from "./storage.ts";
import {
  activeRouteStorageKey,
  clipText,
  parseStoredRoute,
  serializeStoredRoute,
  type StoredRoute,
} from "./pure.ts";
import { CampaignsView } from "./views/campaigns.tsx";
import { PlayView } from "./views/play.tsx";
import { SetupView } from "./views/setup.tsx";
import { TavolaSettingsView } from "./views/tavola-settings.tsx";

export function TavolaView({
  capabilityProps,
  locale,
  direction,
}: {
  capabilityProps: TavolaCapabilityProps;
  locale: string;
  direction: "ltr" | "rtl";
}) {
  const [announcement, setAnnouncement] = useState("");
  const [route, setRoute] = useState<StoredRoute>(
    () => parseStoredRoute(readSessionValue(activeRouteStorageKey())) ?? { screen: "campaigns" },
  );

  useEffect(() => {
    writeSessionValue(activeRouteStorageKey(), serializeStoredRoute(route));
  }, [route]);

  const announce = useCallback((message: string) => {
    const bounded = clipText(message, 320);
    if (!bounded) return;
    setAnnouncement((previous) => (previous === bounded ? `${bounded} ` : bounded));
  }, []);

  const openCampaign = useCallback((campaignId: string, screen: "setup" | "play") => {
    if (screen === "setup") setRoute({ screen: "setup", campaignId });
    else setRoute({ screen: "play", campaignId });
  }, []);

  const newCampaign = useCallback(() => {
    setRoute({ screen: "setup", campaignId: null });
  }, []);

  const backToCampaigns = useCallback(() => {
    setRoute({ screen: "campaigns" });
  }, []);

  const enterPlay = useCallback((campaignId: string) => {
    setRoute({ screen: "play", campaignId });
  }, []);

  const openSetup = useCallback((campaignId: string) => {
    setRoute({ screen: "setup", campaignId });
  }, []);

  const openTavolaSettings = useCallback(() => {
    setRoute({ screen: "tavola-settings" });
  }, []);

  const changeRoute = useCallback((next: StoredRoute) => {
    setRoute(next);
  }, []);

  const isPlay = route.screen === "play";
  return (
    <section
      className={isPlay ? "tavola tavola-play-host" : "tavola"}
      lang={locale}
      dir={direction}
      aria-label="Tavola"
    >
      {!isPlay ? (
        <header className="tavola-header">
          <h1>Tavola</h1>
        </header>
      ) : (
        <h1 className="tavola-sr">Tavola</h1>
      )}
      <p className="tavola-sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {route.screen === "campaigns" ? (
        <CampaignsView
          locale={locale}
          onOpen={openCampaign}
          onNewCampaign={newCampaign}
          onOpenTavolaSettings={openTavolaSettings}
          onAnnounce={announce}
        />
      ) : null}
      {route.screen === "tavola-settings" ? (
        <TavolaSettingsView
          capabilityProps={capabilityProps}
          onBack={backToCampaigns}
          onAnnounce={announce}
        />
      ) : null}
      {route.screen === "setup" ? (
        <SetupView
          initialCampaignId={route.campaignId}
          capabilityProps={capabilityProps}
          onBack={backToCampaigns}
          onRouteChange={changeRoute}
          onEnterPlay={enterPlay}
          onAnnounce={announce}
        />
      ) : null}
      {route.screen === "play" ? (
        <PlayView
          key={route.campaignId}
          campaignId={route.campaignId}
          capabilityProps={capabilityProps}
          onBack={backToCampaigns}
          onOpenSetup={openSetup}
          onAnnounce={announce}
        />
      ) : null}
    </section>
  );
}
