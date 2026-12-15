import type { ChangeEvent, FormEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CAMPAIGN_LIMITS } from "../core/campaign.ts";
import type { ProbeResponse } from "../core/probe.ts";
import {
  cancelProbe,
  createCampaign,
  getCampaign,
  getProbe,
  listCampaigns,
  patchCampaign,
  startProbe,
  toMappedError,
  type Campaign,
  type CampaignFields,
  type CampaignSummary,
  type ProbeAction,
  type ProbeJobView,
  type ProbeMetrics,
} from "./api.ts";
import { readSessionValue, writeSessionValue } from "./storage.ts";
import type { TavolaCapabilityProps } from "./props.ts";
import {
  ACTION_KINDS,
  ACTION_TEXT_MAX,
  activeCampaignStorageKey,
  campaignFieldsEqual,
  clipText,
  clientError,
  draftStorageKey,
  formatChangeCounts,
  formatDuration,
  formatIssue,
  formatRepair,
  formatTokenUsage,
  formatUpdatedAt,
  formatYesNo,
  isTerminalJobStatus,
  jobStorageKey,
  nextPollDelayMs,
  parseStoredCampaignId,
  parseStoredJobId,
  parseStoredProbeDraft,
  serializeProbeDraft,
  summarizeProbeResult,
  type ChangeSummary,
  type MappedError,
  type ProbeDraft,
} from "./pure.ts";

const EMPTY_FIELDS: CampaignFields = {
  title: "",
  premise: "",
  tone: "",
  playerName: "",
  playerDescription: "",
};

const ACTION_KIND_LABELS: Record<string, string> = {
  say: "Say",
  do: "Do",
  try: "Try",
};

const BEAT_KIND_LABELS: Record<string, string> = {
  narration: "Narration",
  dialogue: "Dialogue",
  thought: "Thought",
  whisper: "Whisper",
};

function fieldsOf(campaign: Campaign): CampaignFields {
  return {
    title: campaign.title,
    premise: campaign.premise,
    tone: campaign.tone,
    playerName: campaign.playerName,
    playerDescription: campaign.playerDescription,
  };
}

function IssueList({ issues }: { issues: MappedError["issues"] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="tavola-issue-list">
      {issues.map((issue, index) => (
        <li key={`${issue.path}:${issue.code}:${index}`}>{formatIssue(issue)}</li>
      ))}
    </ul>
  );
}

function ErrorBox({ title, error, children }: { title: string; error: MappedError; children?: ReactNode }) {
  return (
    <div className="tavola-notice tavola-error-box">
      <p className="tavola-error-title">{title}</p>
      <p className="tavola-error-text">{clipText(error.message)}</p>
      <IssueList issues={error.issues} />
      {children}
    </div>
  );
}

export function CampaignsView({
  locale,
  onOpen,
  onAnnounce,
}: {
  locale: string;
  onOpen: (campaignId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [form, setForm] = useState<CampaignFields>(EMPTY_FIELDS);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<MappedError | null>(null);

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
        setLoadError(toMappedError(error));
        setLoadState("error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadKey]);

  const updateField =
    (field: keyof CampaignFields) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      setForm((previous) => ({ ...previous, [field]: value }));
    };

  const submitCreate = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const response = await createCampaign({ ...form });
      setForm(EMPTY_FIELDS);
      setCreating(false);
      onOpen(response.campaign.id);
    } catch (error: unknown) {
      setCreating(false);
      const mapped = toMappedError(error);
      setCreateError(mapped);
      onAnnounce(
        mapped.kind === "validation"
          ? "Campaign was not created. Check the form errors."
          : `Campaign was not created. ${clipText(mapped.message)}`,
      );
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitCreate();
  };

  const issuePaths = new Set(createError?.issues.map((issue) => issue.path) ?? []);
  const hasIssue = (path: string) => issuePaths.has(path);

  return (
    <div className="tavola-stack">
      <section className="tavola-section" aria-labelledby="tavola-campaigns-heading">
        <h2 id="tavola-campaigns-heading">Campaigns</h2>
        {loadState === "loading" ? <p>Loading campaigns.</p> : null}
        {loadState === "error" && loadError ? (
          <ErrorBox title="Could not load campaigns" error={loadError}>
            <div className="tavola-actions">
              <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
                Retry
              </button>
            </div>
          </ErrorBox>
        ) : null}
        {loadState === "ready" && campaigns.length === 0 ? (
          <p className="tavola-muted">No campaigns yet. Create a campaign below.</p>
        ) : null}
        {loadState === "ready" && campaigns.length > 0 ? (
          <ul className="tavola-list">
            {campaigns.map((campaign) => (
              <li className="tavola-row" key={campaign.id}>
                <div className="tavola-row-text">
                  <strong>{campaign.title}</strong>
                  <span className="tavola-muted">Updated {formatUpdatedAt(campaign.updatedAt, locale)}</span>
                </div>
                <button
                  type="button"
                  aria-label={`Open ${campaign.title}`}
                  onClick={() => onOpen(campaign.id)}
                >
                  Open
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {loadState === "ready" ? (
          <div className="tavola-actions">
            <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
              Refresh
            </button>
          </div>
        ) : null}
      </section>

      <section className="tavola-section" aria-labelledby="tavola-new-heading">
        <h2 id="tavola-new-heading">New campaign</h2>
        <form
          className="tavola-form"
          onSubmit={onSubmit}
          noValidate
          aria-describedby={createError ? "tavola-new-errors" : undefined}
        >
          {createError ? (
            <div id="tavola-new-errors">
              <ErrorBox title="Could not create the campaign" error={createError} />
            </div>
          ) : null}
          <div className="tavola-field">
            <label htmlFor="tavola-new-title">Title</label>
            <input
              id="tavola-new-title"
              name="title"
              type="text"
              value={form.title}
              onChange={updateField("title")}
              maxLength={CAMPAIGN_LIMITS.titleMax}
              required
              aria-invalid={hasIssue("title") || undefined}
            />
          </div>
          <div className="tavola-field">
            <label htmlFor="tavola-new-premise">Premise</label>
            <textarea
              id="tavola-new-premise"
              name="premise"
              value={form.premise}
              onChange={updateField("premise")}
              maxLength={CAMPAIGN_LIMITS.premiseMax}
              rows={5}
              required
              aria-invalid={hasIssue("premise") || undefined}
            />
          </div>
          <div className="tavola-field">
            <label htmlFor="tavola-new-tone">Tone</label>
            <input
              id="tavola-new-tone"
              name="tone"
              type="text"
              value={form.tone}
              onChange={updateField("tone")}
              maxLength={CAMPAIGN_LIMITS.toneMax}
              required
              aria-invalid={hasIssue("tone") || undefined}
            />
          </div>
          <div className="tavola-field">
            <label htmlFor="tavola-new-player-name">Player name</label>
            <input
              id="tavola-new-player-name"
              name="playerName"
              type="text"
              value={form.playerName}
              onChange={updateField("playerName")}
              maxLength={CAMPAIGN_LIMITS.playerNameMax}
              required
              aria-invalid={hasIssue("playerName") || undefined}
            />
          </div>
          <div className="tavola-field">
            <label htmlFor="tavola-new-player-description">Player description</label>
            <textarea
              id="tavola-new-player-description"
              name="playerDescription"
              value={form.playerDescription}
              onChange={updateField("playerDescription")}
              maxLength={CAMPAIGN_LIMITS.playerDescriptionMax}
              rows={3}
              aria-invalid={hasIssue("playerDescription") || undefined}
            />
            <p className="tavola-muted">Optional.</p>
          </div>
          <div className="tavola-actions">
            <button type="submit" className="tavola-primary" disabled={creating}>
              {creating ? "Creating..." : "Create campaign"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export function CampaignDetailView({
  campaignId,
  locale,
  capabilityProps,
  onBack,
  onAnnounce,
}: {
  campaignId: string;
  locale: string;
  capabilityProps: TavolaCapabilityProps;
  onBack: () => void;
  onAnnounce: (message: string) => void;
}) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<CampaignFields>(EMPTY_FIELDS);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<MappedError | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ currentRevision: number | null } | null>(null);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState<MappedError | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setStatus("loading");
    setLoadError(null);
    getCampaign(campaignId, controller.signal)
      .then((response) => {
        if (cancelled) return;
        setCampaign(response.campaign);
        setRevision(response.revision);
        setDraft(fieldsOf(response.campaign));
        setSaveError(null);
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
  }, [campaignId, reloadKey]);

  const updateField =
    (field: keyof CampaignFields) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      setDraft((previous) => ({ ...previous, [field]: value }));
      setSaveError(null);
      setSaveNotice(null);
    };

  const saveFields = async () => {
    if (saving || connectionBusy || conflict) return;
    if (campaign && campaignFieldsEqual(draft, fieldsOf(campaign))) {
      setSaveError(null);
      setSaveNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const response = await patchCampaign(campaignId, { expectedRevision: revision, ...draft });
      setCampaign(response.campaign);
      setRevision(response.revision);
      setDraft(fieldsOf(response.campaign));
      setSaveNotice("Campaign saved.");
      onAnnounce("Campaign saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setConflict({ currentRevision: mapped.currentRevision });
        onAnnounce("This campaign changed elsewhere. Your edits were not saved.");
      } else {
        setSaveError(mapped);
        onAnnounce(
          mapped.kind === "validation"
            ? "Campaign was not saved. Check the form errors."
            : `Campaign was not saved. ${clipText(mapped.message)}`,
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const saveConnection = async (nextConnectionId: string | null) => {
    setConnectionError(null);
    setConnectionNotice(null);
    try {
      const response = await patchCampaign(campaignId, {
        expectedRevision: revision,
        narratorConnectionId: nextConnectionId,
      });
      setCampaign(response.campaign);
      setRevision(response.revision);
      setConnectionNotice("Narrator connection saved.");
      onAnnounce("Narrator connection saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setConflict({ currentRevision: mapped.currentRevision });
        onAnnounce("This campaign changed elsewhere. Your connection change was not saved.");
      } else {
        setConnectionError(mapped);
        onAnnounce(`Narrator connection was not saved. ${clipText(mapped.message)}`);
      }
    }
  };

  const pickConnection = capabilityProps.ui?.pickConnection;

  const chooseConnection = async () => {
    if (typeof pickConnection !== "function" || connectionBusy || saving || conflict) return;
    setConnectionBusy(true);
    setConnectionError(null);
    setConnectionNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: campaign?.narratorConnectionId ?? null,
        title: "Choose Narrator connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        await saveConnection(value);
      }
    } catch {
      setConnectionError(clientError("The connection picker could not open. Try again."));
    } finally {
      setConnectionBusy(false);
    }
  };

  const issuePaths = new Set(saveError?.issues.map((issue) => issue.path) ?? []);
  const hasIssue = (path: string) => issuePaths.has(path);

  return (
    <div className="tavola-stack">
      <div className="tavola-actions">
        <button type="button" onClick={onBack}>
          Back to Campaigns
        </button>
      </div>

      {status === "loading" ? <p>Loading campaign.</p> : null}

      {status === "error" && loadError ? (
        <ErrorBox title="Could not load the campaign" error={loadError}>
          <div className="tavola-actions">
            <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {status === "ready" && campaign ? (
        <>
          <section className="tavola-section" aria-labelledby="tavola-detail-heading">
            <h2 id="tavola-detail-heading">{campaign.title}</h2>
            <p className="tavola-muted">Updated {formatUpdatedAt(campaign.updatedAt, locale)}</p>

            {conflict ? (
              <div className="tavola-notice tavola-conflict">
                <p className="tavola-error-title">This campaign changed elsewhere</p>
                <p>
                  Your edits are still here and were not saved. Reload the latest version before you save
                  again. Reloading replaces your unsaved edits.
                </p>
                {conflict.currentRevision !== null ? (
                  <p className="tavola-muted">The current revision is {conflict.currentRevision}.</p>
                ) : null}
                <div className="tavola-actions">
                  <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
                    Reload latest
                  </button>
                </div>
              </div>
            ) : null}

            <form
              className="tavola-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveFields();
              }}
              noValidate
            >
              <div className="tavola-field">
                <label htmlFor="tavola-detail-title">Title</label>
                <input
                  id="tavola-detail-title"
                  name="title"
                  type="text"
                  value={draft.title}
                  onChange={updateField("title")}
                  maxLength={CAMPAIGN_LIMITS.titleMax}
                  required
                  aria-invalid={hasIssue("title") || undefined}
                />
              </div>
              <div className="tavola-field">
                <label htmlFor="tavola-detail-premise">Premise</label>
                <textarea
                  id="tavola-detail-premise"
                  name="premise"
                  value={draft.premise}
                  onChange={updateField("premise")}
                  maxLength={CAMPAIGN_LIMITS.premiseMax}
                  rows={5}
                  required
                  aria-invalid={hasIssue("premise") || undefined}
                />
              </div>
              <div className="tavola-field">
                <label htmlFor="tavola-detail-tone">Tone</label>
                <input
                  id="tavola-detail-tone"
                  name="tone"
                  type="text"
                  value={draft.tone}
                  onChange={updateField("tone")}
                  maxLength={CAMPAIGN_LIMITS.toneMax}
                  required
                  aria-invalid={hasIssue("tone") || undefined}
                />
              </div>
              <div className="tavola-field">
                <label htmlFor="tavola-detail-player-name">Player name</label>
                <input
                  id="tavola-detail-player-name"
                  name="playerName"
                  type="text"
                  value={draft.playerName}
                  onChange={updateField("playerName")}
                  maxLength={CAMPAIGN_LIMITS.playerNameMax}
                  required
                  aria-invalid={hasIssue("playerName") || undefined}
                />
              </div>
              <div className="tavola-field">
                <label htmlFor="tavola-detail-player-description">Player description</label>
                <textarea
                  id="tavola-detail-player-description"
                  name="playerDescription"
                  value={draft.playerDescription}
                  onChange={updateField("playerDescription")}
                  maxLength={CAMPAIGN_LIMITS.playerDescriptionMax}
                  rows={3}
                  aria-invalid={hasIssue("playerDescription") || undefined}
                />
              </div>

              {saveError ? <ErrorBox title="Could not save the campaign" error={saveError} /> : null}
              {saveNotice ? <p className="tavola-muted">{saveNotice}</p> : null}

              <div className="tavola-actions">
                <button
                  type="submit"
                  className="tavola-primary"
                  disabled={saving || connectionBusy || conflict !== null}
                >
                  {saving ? "Saving..." : "Save"}
                </button>
              </div>
            </form>
          </section>

          <section className="tavola-section" aria-labelledby="tavola-narrator-heading">
            <h2 id="tavola-narrator-heading">Narrator connection</h2>
            <p>
              <span className="tavola-label">Connection: </span>
              {campaign.narratorConnectionId ? (
                <code>{campaign.narratorConnectionId}</code>
              ) : (
                "No Narrator connection selected."
              )}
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
                  onClick={() => void chooseConnection()}
                  disabled={connectionBusy || saving || conflict !== null}
                >
                  {connectionBusy ? "Choosing..." : "Choose connection"}
                </button>
              </div>
            )}
            {connectionError ? (
              <ErrorBox title="Could not save the Narrator connection" error={connectionError} />
            ) : null}
            {connectionNotice ? <p className="tavola-muted">{connectionNotice}</p> : null}
          </section>

          <ModelProof
            campaignId={campaign.id}
            hasNarratorConnection={Boolean(campaign.narratorConnectionId)}
            onAnnounce={onAnnounce}
          />
        </>
      ) : null}
    </div>
  );
}

function MetricsList({ metrics }: { metrics: ProbeMetrics }) {
  return (
    <dl className="tavola-metrics">
      <div>
        <dt>Latency</dt>
        <dd>{formatDuration(metrics.latencyMs)}</dd>
      </div>
      <div>
        <dt>Finish reason</dt>
        <dd>{metrics.finishReason ? clipText(metrics.finishReason, 80) : "Not reported"}</dd>
      </div>
      <div>
        <dt>Tokens</dt>
        <dd>{formatTokenUsage(metrics)}</dd>
      </div>
      <div>
        <dt>Reasoning effort</dt>
        <dd>{metrics.reasoningEffort ?? "Unset"}</dd>
      </div>
      <div>
        <dt>Mode</dt>
        <dd>{metrics.mode}</dd>
      </div>
      <div>
        <dt>JSON parsed first pass</dt>
        <dd>{formatYesNo(metrics.jsonParsedFirstPass)}</dd>
      </div>
      <div>
        <dt>Schema valid first pass</dt>
        <dd>{formatYesNo(metrics.schemaValidFirstPass)}</dd>
      </div>
      <div>
        <dt>Strict compliant first pass</dt>
        <dd>{formatYesNo(metrics.strictCompliantFirstPass)}</dd>
      </div>
      <div>
        <dt>Repair</dt>
        <dd>{formatRepair(metrics.repairAttempted, metrics.repairSucceeded)}</dd>
      </div>
      <div>
        <dt>Final usable</dt>
        <dd>{formatYesNo(metrics.finalUsable)}</dd>
      </div>
      <div>
        <dt>Strict compliant final</dt>
        <dd>{formatYesNo(metrics.strictCompliantFinal)}</dd>
      </div>
      <div>
        <dt>Semantic violations</dt>
        <dd>{metrics.semanticViolationCount}</dd>
      </div>
      <div>
        <dt>Rejected items</dt>
        <dd>{metrics.rejectedItemCount}</dd>
      </div>
      <div>
        <dt>Dropped fields</dt>
        <dd>{metrics.droppedFieldCount}</dd>
      </div>
      <div>
        <dt>Model</dt>
        <dd>{clipText(metrics.modelName || "Unknown", 120)}</dd>
      </div>
    </dl>
  );
}

function ChangesSummary({ summary }: { summary: ChangeSummary }) {
  return (
    <>
      <p>{formatChangeCounts(summary)}</p>
      {summary.sceneLocation ? <p>Scene: {summary.sceneLocation}</p> : null}
      {summary.checkText ? (
        <p>Proposed check: {summary.checkText}</p>
      ) : (
        <p className="tavola-muted">No check was proposed.</p>
      )}
    </>
  );
}

function ProbeResultView({ result, metrics }: { result: ProbeResponse; metrics: ProbeMetrics }) {
  const summary = summarizeProbeResult(result);
  return (
    <div className="tavola-result-stack">
      <p className="tavola-muted">No campaign changes were saved.</p>
      <section aria-labelledby="tavola-beats-heading">
        <h3 id="tavola-beats-heading">Beats</h3>
        <ol className="tavola-beats">
          {result.beats.map((beat, index) => (
            <li key={index}>
              <span className="tavola-label">
                {BEAT_KIND_LABELS[beat.kind] ?? beat.kind}
                {beat.speaker ? `: ${beat.speaker}` : ""}
              </span>
              <p>{beat.text}</p>
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="tavola-recap-heading">
        <h3 id="tavola-recap-heading">Recap</h3>
        <p>{result.recap}</p>
      </section>
      <section aria-labelledby="tavola-choices-heading">
        <h3 id="tavola-choices-heading">Choices</h3>
        {result.choices.length > 0 ? (
          <ul className="tavola-choice-list">
            {result.choices.map((choice, index) => (
              <li key={index}>
                <span className="tavola-label">{ACTION_KIND_LABELS[choice.kind] ?? choice.kind}</span>{" "}
                {choice.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="tavola-muted">No choices were offered.</p>
        )}
      </section>
      <section aria-labelledby="tavola-changes-heading">
        <h3 id="tavola-changes-heading">Changes</h3>
        <ChangesSummary summary={summary} />
      </section>
      <section aria-labelledby="tavola-metrics-heading">
        <h3 id="tavola-metrics-heading">Metrics</h3>
        <MetricsList metrics={metrics} />
      </section>
    </div>
  );
}

function ModelProof({
  campaignId,
  hasNarratorConnection,
  onAnnounce,
}: {
  campaignId: string;
  hasNarratorConnection: boolean;
  onAnnounce: (message: string) => void;
}) {
  const [draft, setDraft] = useState<ProbeDraft>(() => {
    return parseStoredProbeDraft(readSessionValue(draftStorageKey(campaignId))) ?? { kind: "say", text: "" };
  });
  const [activeJobId, setActiveJobId] = useState<string | null>(() =>
    parseStoredJobId(readSessionValue(jobStorageKey(campaignId))),
  );
  const [job, setJob] = useState<ProbeJobView | null>(null);
  const [startError, setStartError] = useState<MappedError | null>(null);
  const [pollError, setPollError] = useState<MappedError | null>(null);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [pollAttempt, setPollAttempt] = useState(0);
  const announcedJobIdRef = useRef<string | null>(null);

  const announceStartedOnce = useCallback(
    (jobId: string) => {
      if (announcedJobIdRef.current === jobId) return;
      announcedJobIdRef.current = jobId;
      onAnnounce("Probe started.");
    },
    [onAnnounce],
  );

  useEffect(() => {
    writeSessionValue(draftStorageKey(campaignId), serializeProbeDraft(draft));
  }, [campaignId, draft]);

  useEffect(() => {
    writeSessionValue(jobStorageKey(campaignId), activeJobId);
  }, [campaignId, activeJobId]);

  useEffect(() => {
    if (!activeJobId) return;
    announceStartedOnce(activeJobId);
    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    let consecutiveErrors = 0;
    let lastStatus: string | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const announceTerminal = (view: ProbeJobView) => {
      if (view.status === "succeeded") {
        const count = view.result ? view.result.beats.length : 0;
        onAnnounce(`Probe finished. ${count} ${count === 1 ? "beat" : "beats"} returned.`);
      } else if (view.status === "cancelled") {
        onAnnounce("Probe cancelled.");
      } else if (view.status === "failed") {
        onAnnounce(`Probe failed. ${clipText(view.error?.message ?? "The probe failed.")}`);
      }
    };

    const finish = (view: ProbeJobView) => {
      setJob(view);
      setPollError(null);
      if (isTerminalJobStatus(view.status)) {
        setActiveJobId(null);
        announceTerminal(view);
      }
    };

    const schedule = () => {
      if (cancelled || timer !== null) return;
      const delay = nextPollDelayMs(document.visibilityState === "visible", lastStatus, consecutiveErrors);
      if (delay === null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void poll();
      }, delay);
    };

    const poll = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      controller = new AbortController();
      try {
        const view = await getProbe(activeJobId, controller.signal);
        if (cancelled) return;
        consecutiveErrors = 0;
        lastStatus = view.status;
        finish(view);
        if (!isTerminalJobStatus(view.status)) schedule();
      } catch (error: unknown) {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        setPollError(mapped);
        if (mapped.kind === "not_found") {
          setJob(null);
          setActiveJobId(null);
          onAnnounce(`Probe status was not found. ${clipText(mapped.message)}`);
          return;
        }
        consecutiveErrors += 1;
        onAnnounce(`Could not get the probe status. ${clipText(mapped.message)}`);
        schedule();
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        clearTimer();
        void poll();
      } else {
        clearTimer();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      cancelled = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeJobId, pollAttempt, onAnnounce, announceStartedOnce]);

  const sendProbe = async (action: ProbeAction) => {
    if (sending || activeJobId) return;
    if (action.text.trim().length === 0) {
      setStartError(clientError("Enter the action text.", "validation"));
      return;
    }
    setSending(true);
    setStartError(null);
    setPollError(null);
    setJob(null);
    try {
      const response = await startProbe(campaignId, action);
      announceStartedOnce(response.jobId);
      setActiveJobId(response.jobId);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "job_running" && mapped.jobId) {
        announceStartedOnce(mapped.jobId);
        setActiveJobId(mapped.jobId);
      } else {
        setStartError(mapped);
        onAnnounce(`Probe was not started. ${clipText(mapped.message)}`);
      }
    } finally {
      setSending(false);
    }
  };

  const cancelRunning = async () => {
    if (!activeJobId || cancelling) return;
    setCancelling(true);
    setPollError(null);
    try {
      const view = await cancelProbe(activeJobId);
      setJob(view);
      setActiveJobId(null);
      if (view.status === "succeeded") {
        const count = view.result ? view.result.beats.length : 0;
        onAnnounce(`Probe finished. ${count} ${count === 1 ? "beat" : "beats"} returned.`);
      } else if (view.status === "cancelled") {
        onAnnounce("Probe cancelled.");
      } else if (view.status === "failed") {
        onAnnounce(`Probe failed. ${clipText(view.error?.message ?? "The probe failed.")}`);
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setPollError(mapped);
      onAnnounce(`Could not cancel the probe. ${clipText(mapped.message)}`);
    } finally {
      setCancelling(false);
    }
  };

  const retry = () => {
    if (activeJobId) {
      setPollError(null);
      setPollAttempt((value) => value + 1);
      return;
    }
    void sendProbe({ kind: draft.kind, text: draft.text });
  };

  const running = activeJobId !== null;
  const busy = running || sending;
  const elapsedMs = job?.metrics.latencyMs ?? 0;

  return (
    <section className="tavola-section" aria-labelledby="tavola-probe-heading">
      <h2 id="tavola-probe-heading">Model proof</h2>
      <p>This proof sends one probe to the Narrator connection. It makes no campaign changes.</p>
      {!hasNarratorConnection ? (
        <p className="tavola-notice">Choose a Narrator connection before you send a probe.</p>
      ) : null}

      <form
        className="tavola-form"
        onSubmit={(event) => {
          event.preventDefault();
          void sendProbe({ kind: draft.kind, text: draft.text });
        }}
      >
        <fieldset className="tavola-fieldset">
          <legend>Action kind</legend>
          <div className="tavola-radio-row">
            {ACTION_KINDS.map((kind) => (
              <label className="tavola-radio" key={kind}>
                <input
                  type="radio"
                  name="tavola-probe-kind"
                  value={kind}
                  checked={draft.kind === kind}
                  onChange={() => setDraft((previous) => ({ ...previous, kind }))}
                />
                <span>{ACTION_KIND_LABELS[kind]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="tavola-field">
          <label htmlFor="tavola-probe-text">Action</label>
          <textarea
            id="tavola-probe-text"
            name="actionText"
            value={draft.text}
            onChange={(event) => {
              const text = event.target.value;
              setDraft((previous) => ({ ...previous, text }));
            }}
            maxLength={ACTION_TEXT_MAX}
            rows={3}
          />
        </div>
        <div className="tavola-actions">
          <button type="submit" className="tavola-primary" disabled={busy || !hasNarratorConnection}>
            {sending ? "Sending..." : "Send probe"}
          </button>
          {running ? (
            <button type="button" onClick={() => void cancelRunning()} disabled={cancelling}>
              {cancelling ? "Cancelling..." : "Cancel"}
            </button>
          ) : null}
        </div>
      </form>

      {running ? (
        <div className="tavola-notice">
          <p className="tavola-label">Probe running.</p>
          <p>Elapsed time: {formatDuration(elapsedMs)}</p>
          {pollError ? (
            <ErrorBox title="Could not get the probe status" error={pollError}>
              <div className="tavola-actions">
                <button type="button" onClick={retry}>
                  Retry
                </button>
              </div>
            </ErrorBox>
          ) : null}
        </div>
      ) : null}

      {!running && pollError && !job && !startError ? (
        <ErrorBox title="Could not get the probe status" error={pollError}>
          <div className="tavola-actions">
            <button type="button" onClick={retry}>
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {startError && !running ? (
        <ErrorBox title="Probe request failed" error={startError}>
          {startError.kind !== "validation" ? (
            <div className="tavola-actions">
              <button type="button" onClick={retry}>
                Retry
              </button>
            </div>
          ) : null}
        </ErrorBox>
      ) : null}

      {!running && job ? (
        job.status === "succeeded" && job.result ? (
          <ProbeResultView result={job.result} metrics={job.metrics} />
        ) : (
          <ErrorBox
            title={job.status === "cancelled" ? "Probe cancelled" : "Probe failed"}
            error={clientError(
              job.error?.message ??
                (job.status === "succeeded" ? "The probe did not return a result." : "The probe failed."),
            )}
          >
            <MetricsList metrics={job.metrics} />
            <div className="tavola-actions">
              <button type="button" onClick={retry}>
                Retry
              </button>
            </div>
          </ErrorBox>
        )
      ) : null}
    </section>
  );
}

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
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(() =>
    parseStoredCampaignId(readSessionValue(activeCampaignStorageKey())),
  );

  useEffect(() => {
    writeSessionValue(activeCampaignStorageKey(), selectedCampaignId);
  }, [selectedCampaignId]);

  const announce = useCallback((message: string) => {
    const bounded = clipText(message, 320);
    if (!bounded) return;
    setAnnouncement((previous) => (previous === bounded ? `${bounded} ` : bounded));
  }, []);

  const openCampaign = useCallback((campaignId: string) => {
    setSelectedCampaignId(campaignId);
  }, []);

  const backToCampaigns = useCallback(() => {
    setSelectedCampaignId(null);
  }, []);

  return (
    <section className="tavola" lang={locale} dir={direction} aria-label="Tavola">
      <header className="tavola-header">
        <h1>Tavola</h1>
      </header>
      <p className="tavola-sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {selectedCampaignId ? (
        <CampaignDetailView
          key={selectedCampaignId}
          campaignId={selectedCampaignId}
          locale={locale}
          capabilityProps={capabilityProps}
          onBack={backToCampaigns}
          onAnnounce={announce}
        />
      ) : (
        <CampaignsView locale={locale} onOpen={openCampaign} onAnnounce={announce} />
      )}
    </section>
  );
}
