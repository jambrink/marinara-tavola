import type { ChangeEvent, FormEvent } from "react";
import { useEffect, useState } from "react";
import {
  createCampaign,
  getCampaign,
  patchCampaign,
  startOpening,
  toMappedError,
  type Campaign,
  type CampaignPatchInput,
  type ProgressSummary,
} from "../api.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  CAMPAIGN_FIELD_LABELS,
  CAMPAIGN_FIELD_LIMITS,
  campaignDraftStorageKey,
  campaignStateLabel,
  campaignToDraft,
  changedCampaignFields,
  clipText,
  clientError,
  decideOpeningStartError,
  decideOpeningStartPayload,
  decideTerminalFailure,
  emptyCampaignDraft,
  jobFailureTitle,
  generateRequestId,
  newCampaignDraftStorageKey,
  openingStorageKey,
  parseStoredCampaignDraft,
  parseStoredOpeningState,
  serializeCampaignDraft,
  serializeOpeningState,
  type CampaignDraftState,
  type CampaignState,
  type CampaignTextField,
  type MappedError,
  type OpeningStartDecision,
  type StoredRoute,
} from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

const FIELD_ORDER: Array<{
  field: CampaignTextField;
  multiline: boolean;
  rows?: number;
  required: boolean;
  testId: string;
}> = [
  { field: "title", multiline: false, required: true, testId: "setup-title" },
  { field: "premise", multiline: true, rows: 5, required: true, testId: "setup-premise" },
  { field: "tone", multiline: false, required: true, testId: "setup-tone" },
  {
    field: "writingDirections",
    multiline: true,
    rows: 4,
    required: false,
    testId: "setup-writing-directions",
  },
  { field: "playerName", multiline: false, required: true, testId: "setup-player-name" },
  {
    field: "playerDescription",
    multiline: true,
    rows: 3,
    required: false,
    testId: "setup-player-description",
  },
  { field: "contentSetting", multiline: true, rows: 2, required: false, testId: "setup-content-setting" },
  { field: "contentLimits", multiline: true, rows: 3, required: false, testId: "setup-content-limits" },
];

function readStoredDraft(campaignId: string | null): CampaignDraftState | null {
  const key = campaignId ? campaignDraftStorageKey(campaignId) : newCampaignDraftStorageKey();
  return parseStoredCampaignDraft(readSessionValue(key));
}

function clearOpening(campaignId: string): void {
  writeSessionValue(openingStorageKey(campaignId), null);
}

export function SetupView({
  initialCampaignId,
  capabilityProps,
  onBack,
  onRouteChange,
  onEnterPlay,
  onAnnounce,
}: {
  initialCampaignId: string | null;
  capabilityProps: TavolaCapabilityProps;
  onBack: () => void;
  onRouteChange: (route: StoredRoute) => void;
  onEnterPlay: (campaignId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const [loadedCampaignId] = useState<string | null>(initialCampaignId);
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(initialCampaignId);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    initialCampaignId ? "loading" : "ready",
  );
  const [blockedState, setBlockedState] = useState<"invalid" | "unsupported" | null>(null);
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [revision, setRevision] = useState<number | null>(null);
  const [campaignState, setCampaignState] = useState<CampaignState>("draft");
  const [progress, setProgress] = useState<ProgressSummary | null>(null);
  const [draft, setDraft] = useState<CampaignDraftState>(
    () => readStoredDraft(initialCampaignId) ?? emptyCampaignDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ title: string; error: MappedError } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ currentRevision: number | null } | null>(null);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState<MappedError | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!loadedCampaignId) return;
    let cancelled = false;
    const controller = new AbortController();
    setStatus("loading");
    setLoadError(null);
    setBlockedState(null);
    getCampaign(loadedCampaignId, controller.signal)
      .then((response) => {
        if (cancelled) return;
        if (response.state === "invalid" || response.state === "unsupported" || !response.campaign) {
          setCampaign(null);
          setRevision(response.revision);
          setCampaignState(response.state);
          setBlockedState(response.state === "unsupported" ? "unsupported" : "invalid");
          setStatus("ready");
          return;
        }
        const current = response.campaign;
        setCampaign(current);
        setRevision(response.revision);
        setCampaignState(response.state);
        setProgress(response.progress);
        const stored = readStoredDraft(loadedCampaignId);
        const base = campaignToDraft(current);
        setDraft(
          stored
            ? {
                fields: stored.fields,
                narratorConnectionId: stored.narratorConnectionId ?? base.narratorConnectionId,
              }
            : base,
        );
        setErrorBox(null);
        setSaveNotice(null);
        setConflict(null);
        setConnectionError(null);
        setConnectionNotice(null);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setLoadError(toMappedError(error));
        setStatus("error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [loadedCampaignId, reloadKey]);

  useEffect(() => {
    if (status !== "ready" || blockedState !== null) return;
    const key = activeCampaignId ? campaignDraftStorageKey(activeCampaignId) : newCampaignDraftStorageKey();
    writeSessionValue(key, serializeCampaignDraft(draft));
  }, [activeCampaignId, blockedState, draft, status]);

  const busy = saving || starting;
  const headTurnId = progress?.headTurnId ?? null;
  const canEdit =
    status === "ready" && blockedState === null && campaignState !== "running" && headTurnId === null;

  const announce = (message: string) => onAnnounce(message);

  const handleSaveFailure = (error: unknown) => {
    const mapped = toMappedError(error);
    if (mapped.kind === "conflict") {
      setConflict({ currentRevision: mapped.currentRevision });
      setErrorBox(null);
      announce("This campaign changed elsewhere. Your edits were not saved.");
      return;
    }
    setErrorBox({ title: "Could not save the campaign", error: mapped });
    announce(
      mapped.kind === "validation"
        ? "Campaign was not saved. Check the form errors."
        : `Campaign was not saved. ${clipText(mapped.message)}`,
    );
  };

  const persistDraft = async (
    notifySaved: boolean,
  ): Promise<{ ok: true; campaignId: string; revision: number } | { ok: false }> => {
    setErrorBox(null);
    setSaveNotice(null);
    try {
      if (!activeCampaignId) {
        const response = await createCampaign({
          ...draft.fields,
          narratorConnectionId: draft.narratorConnectionId,
        });
        const current = response.campaign;
        const campaignId = current.id;
        const nextDraft = campaignToDraft(current);
        setActiveCampaignId(campaignId);
        setCampaign(current);
        setRevision(response.revision);
        setCampaignState("draft");
        setProgress(null);
        setDraft(nextDraft);
        writeSessionValue(newCampaignDraftStorageKey(), null);
        writeSessionValue(campaignDraftStorageKey(campaignId), serializeCampaignDraft(nextDraft));
        onRouteChange({ screen: "setup", campaignId });
        if (notifySaved) {
          setSaveNotice("Campaign saved.");
          announce("Campaign saved.");
        }
        return { ok: true, campaignId, revision: response.revision };
      }
      if (!campaign || revision === null) return { ok: false };
      const baseDraft = campaignToDraft(campaign);
      const changes = changedCampaignFields(baseDraft.fields, draft.fields);
      let changeCount = Object.keys(changes).length;
      const patch: CampaignPatchInput = { expectedRevision: revision, ...changes };
      if (draft.narratorConnectionId !== campaign.narratorConnectionId) {
        patch.narratorConnectionId = draft.narratorConnectionId;
        changeCount += 1;
      }
      if (changeCount === 0) {
        if (notifySaved) {
          setSaveNotice("No changes to save.");
          announce("No changes to save.");
        }
        return { ok: true, campaignId: activeCampaignId, revision };
      }
      const response = await patchCampaign(activeCampaignId, patch);
      const current = response.campaign;
      const nextDraft = campaignToDraft(current);
      setCampaign(current);
      setRevision(response.revision);
      setDraft(nextDraft);
      writeSessionValue(campaignDraftStorageKey(activeCampaignId), serializeCampaignDraft(nextDraft));
      if (notifySaved) {
        setSaveNotice("Campaign saved.");
        announce("Campaign saved.");
      }
      return { ok: true, campaignId: activeCampaignId, revision: response.revision };
    } catch (error: unknown) {
      handleSaveFailure(error);
      return { ok: false };
    }
  };

  const applyStartDecision = (decision: OpeningStartDecision, campaignId: string, requestId: string) => {
    if (decision.action === "poll") {
      writeSessionValue(
        openingStorageKey(campaignId),
        serializeOpeningState({ requestId: decision.requestId ?? requestId, jobId: decision.jobId }),
      );
      announce("Opening started.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "committed") {
      clearOpening(campaignId);
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "terminal") {
      if (decideTerminalFailure(decision.code).action === "confirm") {
        // Keep the stored request and hand off to Play, which offers Check again.
        announce("The result is not confirmed yet. Check again in Play.");
        onEnterPlay(campaignId);
        return;
      }
      clearOpening(campaignId);
      const title =
        jobFailureTitle(decision.code) ??
        (decision.status === "cancelled" ? "The opening was cancelled" : "The opening failed");
      setErrorBox({ title, error: clientError(decision.message) });
      announce(`The opening did not start. ${clipText(decision.message)}`);
      return;
    }
    if (decision.action === "interrupted") {
      clearOpening(campaignId);
      setErrorBox({ title: "The opening was interrupted", error: clientError(decision.message) });
      announce("The opening was interrupted. Start a new opening.");
      return;
    }
    if (decision.action === "rejoin") {
      writeSessionValue(
        openingStorageKey(campaignId),
        serializeOpeningState({ requestId: null, jobId: decision.jobId }),
      );
      announce("The opening is already in progress.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "not_draft") {
      clearOpening(campaignId);
      announce("This campaign already has a committed opening.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "turn_lost") {
      // Terminal: drop the stored request. Setup does not replay it.
      clearOpening(campaignId);
      setErrorBox({ title: "The opening was lost", error: clientError(decision.message) });
      announce("The opening was lost. Its turn could not be loaded.");
      return;
    }
    if (decision.clearRequestId) clearOpening(campaignId);
    if (decision.error.kind === "conflict") {
      setErrorBox(null);
      setConflict({ currentRevision: decision.error.currentRevision });
      announce("This campaign changed elsewhere. Reload the latest version before you start.");
      return;
    }
    setErrorBox({ title: "Could not start the opening", error: decision.error });
    announce(`The opening did not start. ${clipText(decision.error.message)}`);
  };

  const save = async () => {
    if (saving || starting || connectionBusy || conflict !== null || !canEdit) return;
    setSaving(true);
    try {
      await persistDraft(true);
    } finally {
      setSaving(false);
    }
  };

  const start = async () => {
    if (saving || starting || connectionBusy || conflict !== null || !canEdit) return;
    if (!draft.narratorConnectionId) {
      const mapped = clientError("Choose a Narrator connection before you start the campaign.", "validation");
      setErrorBox({ title: "Could not start the opening", error: mapped });
      announce(mapped.message);
      return;
    }
    setStarting(true);
    try {
      const saved = await persistDraft(false);
      if (!saved.ok) return;
      const campaignId = saved.campaignId;
      const stored = parseStoredOpeningState(readSessionValue(openingStorageKey(campaignId)));
      let requestId = stored.requestId;
      if (!requestId) {
        requestId = generateRequestId();
        writeSessionValue(openingStorageKey(campaignId), serializeOpeningState({ requestId, jobId: null }));
      }
      try {
        const payload = await startOpening(campaignId, requestId);
        applyStartDecision(decideOpeningStartPayload(payload), campaignId, requestId);
      } catch (error: unknown) {
        applyStartDecision(decideOpeningStartError(toMappedError(error)), campaignId, requestId);
      }
    } finally {
      setStarting(false);
    }
  };

  const pickConnection = capabilityProps.ui?.pickConnection;

  const chooseConnection = async () => {
    if (typeof pickConnection !== "function" || connectionBusy || busy || conflict !== null) {
      return;
    }
    setConnectionBusy(true);
    setConnectionError(null);
    setConnectionNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: draft.narratorConnectionId,
        title: "Choose Narrator connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setDraft((previous) => ({ ...previous, narratorConnectionId: value }));
        setErrorBox(null);
        setSaveNotice(null);
        if (value) {
          setConnectionNotice("Narrator connection selected. Save or start the campaign to keep it.");
          announce("Narrator connection selected.");
        } else {
          setConnectionNotice("No Narrator connection selected.");
          announce("No Narrator connection selected.");
        }
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setConnectionError(mapped);
      announce(mapped.message);
    } finally {
      setConnectionBusy(false);
    }
  };

  const reloadLatest = () => {
    if (activeCampaignId) writeSessionValue(campaignDraftStorageKey(activeCampaignId), null);
    setConflict(null);
    setErrorBox(null);
    setSaveNotice(null);
    setConnectionError(null);
    setConnectionNotice(null);
    setReloadKey((value) => value + 1);
  };

  const updateField =
    (field: CampaignTextField) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (busy) return;
      const value = event.target.value;
      setDraft((previous) => ({ ...previous, fields: { ...previous.fields, [field]: value } }));
      setErrorBox(null);
      setSaveNotice(null);
      setConnectionError(null);
      setConnectionNotice(null);
    };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save();
  };

  const issuePaths = new Set(errorBox?.error.issues.map((issue) => issue.path) ?? []);
  const hasIssue = (field: CampaignTextField) => issuePaths.has(field);

  return (
    <section className="tavola-section" aria-labelledby="tavola-setup-heading" data-testid="setup-screen">
      <div className="tavola-actions">
        <button type="button" data-testid="setup-back" onClick={onBack}>
          Back to Campaigns
        </button>
      </div>
      <h2 id="tavola-setup-heading" data-testid="setup-heading">
        Campaign setup
      </h2>

      {status === "loading" ? <p>Loading campaign.</p> : null}

      {status === "error" && loadError ? (
        <ErrorBox title="Could not load the campaign" error={loadError} testId="setup-load-error">
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="setup-load-retry"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {status === "ready" && blockedState ? (
        <div className="tavola-notice" data-testid="setup-read-only">
          <p className="tavola-label">{campaignStateLabel(blockedState)}</p>
          <p>Tavola cannot edit this campaign.</p>
        </div>
      ) : null}

      {status === "ready" && blockedState === null && !canEdit ? (
        <div className="tavola-notice" data-testid="setup-blocked">
          <p>
            {campaignState === "running"
              ? "An opening is in progress for this campaign."
              : "This campaign already has a committed opening."}
          </p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="setup-open-play"
              onClick={() => {
                if (activeCampaignId) onEnterPlay(activeCampaignId);
              }}
            >
              Open Play
            </button>
          </div>
        </div>
      ) : null}

      {status === "ready" && blockedState === null && canEdit ? (
        <>
          {conflict ? (
            <div className="tavola-notice tavola-conflict" data-testid="setup-conflict">
              <p className="tavola-error-title">This campaign changed elsewhere</p>
              <p>
                Your edits are still here and were not saved. Reload the latest version before you save again.
                Reloading replaces your unsaved edits.
              </p>
              {conflict.currentRevision !== null ? (
                <p className="tavola-muted">The current revision is {conflict.currentRevision}.</p>
              ) : null}
              <div className="tavola-actions">
                <button type="button" data-testid="setup-reload-latest" onClick={reloadLatest}>
                  Reload latest
                </button>
              </div>
            </div>
          ) : null}

          <form
            className="tavola-form"
            onSubmit={onSubmit}
            noValidate
            aria-busy={busy || undefined}
            aria-describedby={errorBox ? "tavola-setup-errors" : undefined}
          >
            {errorBox ? (
              <div id="tavola-setup-errors">
                <ErrorBox
                  title={errorBox.title}
                  error={errorBox.error}
                  testId="setup-error"
                  reason={errorBox.error.code ?? errorBox.error.kind}
                />
              </div>
            ) : null}

            {FIELD_ORDER.map(({ field, multiline, rows, required, testId }) => {
              const label = CAMPAIGN_FIELD_LABELS[field];
              const inputId = `tavola-setup-${field}`;
              const invalid = hasIssue(field) || undefined;
              return (
                <div className="tavola-field" key={field}>
                  <label htmlFor={inputId}>{label}</label>
                  {multiline ? (
                    <textarea
                      id={inputId}
                      name={field}
                      data-testid={testId}
                      value={draft.fields[field]}
                      onChange={updateField(field)}
                      readOnly={busy}
                      maxLength={CAMPAIGN_FIELD_LIMITS[field]}
                      rows={rows}
                      required={required}
                      aria-invalid={invalid}
                    />
                  ) : (
                    <input
                      id={inputId}
                      name={field}
                      data-testid={testId}
                      type="text"
                      value={draft.fields[field]}
                      onChange={updateField(field)}
                      readOnly={busy}
                      maxLength={CAMPAIGN_FIELD_LIMITS[field]}
                      required={required}
                      aria-invalid={invalid}
                    />
                  )}
                  {!required ? <p className="tavola-muted">Optional.</p> : null}
                </div>
              );
            })}

            <div className="tavola-section" aria-labelledby="tavola-setup-narrator-heading">
              <h3 id="tavola-setup-narrator-heading">Narrator connection</h3>
              <p>
                <span className="tavola-label">Connection: </span>
                <span data-testid="setup-connection-value">
                  {draft.narratorConnectionId ? (
                    <code>{draft.narratorConnectionId}</code>
                  ) : (
                    "No Narrator connection selected."
                  )}
                </span>
              </p>
              {typeof pickConnection !== "function" ? (
                <p className="tavola-notice">
                  Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara
                  Engine to choose a Narrator connection.
                </p>
              ) : (
                <div className="tavola-actions">
                  <button
                    type="button"
                    data-testid="setup-connection-picker"
                    onClick={() => void chooseConnection()}
                    disabled={connectionBusy || busy || conflict !== null}
                  >
                    {connectionBusy ? "Choosing..." : "Choose connection"}
                  </button>
                </div>
              )}
              {!draft.narratorConnectionId ? (
                <p className="tavola-notice" data-testid="setup-connection-required">
                  Choose a Narrator connection before you start the campaign.
                </p>
              ) : null}
              {connectionError ? (
                <ErrorBox
                  title="Could not choose the Narrator connection"
                  error={connectionError}
                  testId="setup-connection-error"
                />
              ) : null}
              {connectionNotice ? (
                <p className="tavola-muted" data-testid="setup-connection-notice">
                  {connectionNotice}
                </p>
              ) : null}
            </div>

            <div className="tavola-actions">
              <button
                type="submit"
                data-testid="setup-save"
                disabled={saving || starting || connectionBusy || conflict !== null}
              >
                {saving ? "Saving..." : "Save"}
              </button>
              <button
                type="button"
                className="tavola-primary"
                data-testid="setup-start"
                onClick={() => void start()}
                disabled={
                  saving || starting || connectionBusy || conflict !== null || !draft.narratorConnectionId
                }
              >
                {starting ? "Starting..." : "Start campaign"}
              </button>
            </div>

            {saveNotice ? (
              <p className="tavola-muted" data-testid="setup-save-notice">
                {saveNotice}
              </p>
            ) : null}
          </form>
        </>
      ) : null}
    </section>
  );
}
