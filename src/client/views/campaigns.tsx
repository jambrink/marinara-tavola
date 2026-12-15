import { useEffect, useState } from "react";
import { listCampaigns, toMappedError, type CampaignSummary } from "../api.ts";
import { campaignRowAction, campaignStateLabel, formatUpdatedAt, type MappedError } from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

export function CampaignsView({
  locale,
  onOpen,
  onNewCampaign,
  onAnnounce,
}: {
  locale: string;
  onOpen: (campaignId: string, screen: "setup" | "play") => void;
  onNewCampaign: () => void;
  onAnnounce: (message: string) => void;
}) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoadState("loading");
    setLoadError(null);
    listCampaigns(controller.signal)
      .then((payload) => {
        if (cancelled) return;
        setCampaigns(Array.isArray(payload.campaigns) ? payload.campaigns : []);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        setLoadError(mapped);
        setLoadState("error");
        onAnnounce(`Could not load campaigns. ${mapped.message}`);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadKey, onAnnounce]);

  return (
    <section
      className="tavola-section"
      aria-labelledby="tavola-campaigns-heading"
      data-testid="campaigns-screen"
    >
      <div className="tavola-header">
        <h2 id="tavola-campaigns-heading">Campaigns</h2>
        <div className="tavola-actions">
          <button type="button" className="tavola-primary" data-testid="new-campaign" onClick={onNewCampaign}>
            New campaign
          </button>
        </div>
      </div>

      {loadState === "loading" ? <p>Loading campaigns.</p> : null}

      {loadState === "error" && loadError ? (
        <ErrorBox title="Could not load campaigns" error={loadError} testId="campaigns-error">
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="campaigns-retry"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {loadState === "ready" && campaigns.length === 0 ? (
        <p className="tavola-muted" data-testid="campaigns-empty">
          No campaigns yet. Select New campaign to start one.
        </p>
      ) : null}

      {loadState === "ready" && campaigns.length > 0 ? (
        <ul className="tavola-list" data-testid="campaign-list">
          {campaigns.map((campaign) => {
            const action = campaignRowAction(campaign.state);
            const title = campaign.title || "Untitled campaign";
            return (
              <li
                className="tavola-row"
                key={campaign.id}
                data-testid="campaign-row"
                data-campaign-id={campaign.id}
                data-state={campaign.state}
              >
                <div className="tavola-row-text">
                  <strong>{title}</strong>
                  <span data-testid="campaign-state">{campaignStateLabel(campaign.state)}</span>
                  {campaign.latestRecap ? (
                    <span className="tavola-muted" data-testid="campaign-recap">
                      {campaign.latestRecap}
                    </span>
                  ) : null}
                  <span className="tavola-muted" data-testid="campaign-last-activity">
                    Last activity {formatUpdatedAt(campaign.lastActivityAt ?? campaign.updatedAt, locale)}
                  </span>
                </div>
                {action ? (
                  <button
                    type="button"
                    data-testid="campaign-action"
                    aria-label={`${action.label}: ${title}`}
                    onClick={() => onOpen(campaign.id, action.screen)}
                  >
                    {action.label}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {loadState === "ready" ? (
        <div className="tavola-actions">
          <button
            type="button"
            data-testid="campaigns-refresh"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            Refresh
          </button>
        </div>
      ) : null}
    </section>
  );
}
