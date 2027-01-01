import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  importCampaignBackup,
  importCampaignBackupZip,
  listCampaigns,
  removeCampaign,
  TavolaApiError,
  toMappedError,
  type CampaignSummary,
  type CampaignWriteResponse,
} from "../api.ts";
import {
  BACKUP_MAX_BYTES,
  BACKUP_ZIP_BODY_MAX_BYTES,
  campaignRemoveAvailable,
  campaignRowAction,
  campaignStateLabel,
  clientError,
  clipText,
  formatUpdatedAt,
  isZipBackupFile,
  mapImportBackupError,
  openingFailureNotice,
  parseBackupFileText,
  validateBackupFileSize,
  type MappedError,
} from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

export function CampaignsView({
  locale,
  onOpen,
  onNewCampaign,
  onOpenTavolaSettings,
  onAnnounce,
}: {
  locale: string;
  onOpen: (campaignId: string, screen: "setup" | "play") => void;
  onNewCampaign: () => void;
  onOpenTavolaSettings: () => void;
  onAnnounce: (message: string) => void;
}) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importKey, setImportKey] = useState(0);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<MappedError | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<MappedError | null>(null);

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

  const openImport = () => {
    setImportOpen(true);
    setImportError(null);
    setImportSuccess(null);
  };

  const closeImport = () => {
    if (importBusy) return;
    setImportOpen(false);
    setImportFile(null);
    setImportKey((value) => value + 1);
    setImportError(null);
  };

  const selectImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    setImportFile(event.target.files?.[0] ?? null);
    setImportError(null);
    setImportSuccess(null);
  };

  const submitImport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (importBusy) return;
    setImportSuccess(null);
    const file = importFile;
    if (!file) {
      const mapped = clientError("Choose a backup file to import.", "validation");
      setImportError(mapped);
      onAnnounce(mapped.message);
      return;
    }
    const zip = isZipBackupFile(file.name, file.type);
    const sizeMessage = validateBackupFileSize(file.size, zip ? BACKUP_ZIP_BODY_MAX_BYTES : BACKUP_MAX_BYTES);
    if (sizeMessage) {
      const mapped = clientError(sizeMessage, "backup_too_large");
      setImportError(mapped);
      onAnnounce(clipText(sizeMessage));
      return;
    }
    const finishImport = (response: CampaignWriteResponse, wasZip: boolean) => {
      const title = response.campaign.title || "Untitled campaign";
      // Import fills empty connection fields from the current Tavola defaults,
      // so the follow-up hint names only what is actually still missing.
      const hints: string[] = [];
      if (!response.campaign.narratorConnectionId) {
        hints.push("Choose a Narrator connection in Setup or Settings before you play.");
      }
      if (wasZip && !response.campaign.imageConnectionId) {
        hints.push("Choose an Image connection in Setup or Settings before you paint new art.");
      }
      const message = [`Imported "${title}".`, ...hints].join(" ");
      setImportSuccess(message);
      setImportOpen(false);
      setImportFile(null);
      setImportKey((value) => value + 1);
      setImportError(null);
      onAnnounce(message);
      setReloadKey((value) => value + 1);
    };
    setImportBusy(true);
    setImportError(null);
    try {
      if (zip) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        finishImport(await importCampaignBackupZip(bytes), true);
        return;
      }
      const text = await file.text();
      const parsed = parseBackupFileText(text);
      if (!parsed.ok) {
        const mapped = clientError(parsed.message, "invalid_backup");
        setImportError(mapped);
        onAnnounce(mapped.message);
        return;
      }
      finishImport(await importCampaignBackup(text), false);
    } catch (error: unknown) {
      if (error instanceof TavolaApiError) {
        const mapped = mapImportBackupError(error.mapped);
        setImportError(mapped);
        onAnnounce(`Could not import the campaign. ${clipText(mapped.message)}`);
      } else {
        const mapped = clientError("The backup file could not be read. Try again.");
        setImportError(mapped);
        onAnnounce(mapped.message);
      }
    } finally {
      setImportBusy(false);
    }
  };

  const submitRemove = async (campaignId: string, title: string) => {
    if (removeBusy) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await removeCampaign(campaignId);
      setRemoveTargetId(null);
      onAnnounce(`Removed ${title}.`);
      setReloadKey((value) => value + 1);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setRemoveError(mapped);
      onAnnounce(`The campaign was not removed. ${clipText(mapped.message)}`);
    } finally {
      setRemoveBusy(false);
    }
  };

  return (
    <section
      className="tavola-section"
      aria-labelledby="tavola-campaigns-heading"
      data-testid="campaigns-screen"
    >
      <div className="tavola-header">
        <h2 id="tavola-campaigns-heading">Campaigns</h2>
        <div className="tavola-actions">
          <button type="button" data-testid="open-tavola-settings" onClick={onOpenTavolaSettings}>
            Tavola settings
          </button>
          <button type="button" data-testid="import-campaign" onClick={openImport} disabled={importBusy}>
            Import campaign
          </button>
          <button type="button" className="tavola-primary" data-testid="new-campaign" onClick={onNewCampaign}>
            New campaign
          </button>
        </div>
      </div>

      {importOpen ? (
        <form
          className="tavola-form"
          onSubmit={(event) => void submitImport(event)}
          data-testid="import-form"
          aria-busy={importBusy || undefined}
        >
          <div className="tavola-field">
            <label htmlFor="tavola-import-file">Backup file</label>
            <input
              key={importKey}
              id="tavola-import-file"
              type="file"
              accept="application/json,.json,application/zip,.zip"
              data-testid="import-file"
              onChange={selectImportFile}
              disabled={importBusy}
            />
            <p className="tavola-muted">
              Choose <strong>story only (.json)</strong> to keep the story, linked art choices, and Art
              direction without generated art files. Choose <strong>story + art (.zip)</strong> to also carry
              the generated art files. A JSON backup that declares generated art is refused; import its ZIP
              instead.
            </p>
            {importFile ? (
              <p className="tavola-muted" data-testid="import-file-name">
                {importFile.name}
              </p>
            ) : null}
          </div>
          {importError ? (
            <ErrorBox
              title="Could not import the campaign"
              error={importError}
              testId="import-error"
              reason={importError.code ?? importError.kind}
            />
          ) : null}
          <div className="tavola-actions">
            <button
              type="submit"
              className="tavola-primary"
              data-testid="import-submit"
              disabled={importBusy || !importFile}
            >
              {importBusy ? "Importing..." : "Import"}
            </button>
            <button type="button" data-testid="import-cancel" onClick={closeImport} disabled={importBusy}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {importSuccess ? (
        <div className="tavola-notice" data-testid="import-success">
          <p>{importSuccess}</p>
        </div>
      ) : null}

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

      {removeError ? (
        <ErrorBox title="Could not remove the campaign" error={removeError} testId="campaign-remove-error" />
      ) : null}

      {loadState === "ready" && campaigns.length > 0 ? (
        <ul className="tavola-list" data-testid="campaign-list">
          {campaigns.map((campaign) => {
            const action = campaignRowAction(campaign.state, campaign.openingFailure);
            const openingFailure = openingFailureNotice(campaign.openingFailure);
            const removable = campaignRemoveAvailable(campaign.state);
            const confirming = removeTargetId === campaign.id;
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
                  {openingFailure ? (
                    <span className="tavola-error-text" data-testid="campaign-opening-failure">
                      {openingFailure}
                    </span>
                  ) : null}
                  {campaign.latestRecap ? (
                    <span className="tavola-muted" data-testid="campaign-recap">
                      {campaign.latestRecap}
                    </span>
                  ) : null}
                  <span className="tavola-muted" data-testid="campaign-last-activity">
                    Last activity {formatUpdatedAt(campaign.lastActivityAt ?? campaign.updatedAt, locale)}
                  </span>
                  {confirming ? (
                    <div className="tavola-stack" data-testid="campaign-remove-confirm-box">
                      <p>Remove this campaign? Its progress and all its turns will be deleted.</p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="campaign-remove-confirm"
                          disabled={removeBusy}
                          onClick={() => void submitRemove(campaign.id, title)}
                        >
                          {removeBusy ? "Removing..." : "Confirm remove"}
                        </button>
                        <button
                          type="button"
                          data-testid="campaign-remove-cancel"
                          disabled={removeBusy}
                          onClick={() => setRemoveTargetId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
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
                {removable && !confirming ? (
                  <button
                    type="button"
                    data-testid="campaign-remove"
                    aria-label={`Remove: ${title}`}
                    disabled={removeBusy}
                    onClick={() => {
                      setRemoveError(null);
                      setRemoveTargetId(campaign.id);
                    }}
                  >
                    Remove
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
