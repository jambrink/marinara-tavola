import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  getPlans,
  startCorrection,
  toMappedError,
  type CampaignDetailResponse,
  type PublicNpcView,
  type TurnPlansView,
  type TurnView,
} from "../api.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  applyCorrectionFieldChange,
  buildCorrectionEdit,
  checkTierLabel,
  clipText,
  clientError,
  correctionDraftKey,
  correctionDraftsStorageKey,
  correctionFactKindOptions,
  correctionFields,
  correctionGating,
  correctionRecordKey,
  correctionRecordTestId,
  correctionSaveBlockReason,
  carryingSummary,
  correctionStatusOptions,
  correctionTimePartOptions,
  dueTimeLabel,
  formatPressureClock,
  sceneTimeLabel,
  worldDueLine,
  worldStoryLine,
  generateRequestId,
  getCorrectionDraft,
  groupQuestsByStatus,
  keepsPendingCorrectionRequest,
  nextCorrectionRequestId,
  npcDisplayLabel,
  parseCorrectionDrafts,
  plansForHead,
  playerPresentLabel,
  playerQuestStatusLabel,
  playerTraitsLine,
  pressureCorrectionBaseValues,
  pressureDisplayName,
  recentCauseEntries,
  serializeCorrectionDrafts,
  staleDraftRows,
  storyPlanCastLine,
  storyPlanThreadStartedLabel,
  turnMoveLine,
  withoutPlanFields,
  type CorrectionDraft,
  type CorrectionFieldDescriptor,
  type CorrectionRecordKind,
  type MappedError,
  type PendingCorrectionSave,
} from "../pure.ts";
import type { CampaignTraits } from "../../core/traits.ts";
import { ErrorBox, PitchHistorySection } from "./shared.tsx";

export type CampaignTab = "people" | "quests" | "world" | "facts";

interface FormState {
  busy: boolean;
  error: MappedError | null;
  message: string | null;
}

const EMPTY_FORM_STATE: FormState = { busy: false, error: null, message: null };

function display(value: string | undefined): string {
  return value && value.length > 0 ? value : "Not recorded.";
}

function capitalize(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function npcBaseValues(
  npc: PublicNpcView,
  plan: { want?: string; nextAction?: string; knows?: string[] } | undefined,
  showPlans: boolean,
): Record<string, string> {
  const values: Record<string, string> = {
    name: npc.name,
    knownToPlayer: npc.knownToPlayer ? "true" : "false",
    role: npc.role ?? "",
    summary: npc.summary ?? "",
    appearance: npc.appearance ?? "",
    speech: npc.speech ?? "",
    status: npc.status,
  };
  if (showPlans) {
    values.want = plan?.want ?? "";
    values.nextAction = plan?.nextAction ?? "";
    values.knows = (plan?.knows ?? []).join("\n");
  }
  return values;
}

interface CorrectionFormProps {
  kind: CorrectionRecordKind;
  recordKey: string;
  testId: string;
  baseValues: Record<string, string>;
  draft: CorrectionDraft | null;
  showPlans: boolean;
  open: boolean;
  formState: FormState;
  stale: CorrectionDraft | null;
  locked: boolean;
  fieldOptions: (
    descriptor: CorrectionFieldDescriptor,
    baseValues: Record<string, string>,
  ) => Array<{ value: string; label: string }>;
  onChange: (field: string, value: string) => void;
  onSave: () => void;
  onReopen: () => void;
  onOpenChange: (open: boolean) => void;
}

function CorrectionForm({
  kind,
  testId,
  baseValues,
  draft,
  showPlans,
  open,
  formState,
  stale,
  locked,
  fieldOptions,
  onChange,
  onSave,
  onReopen,
  onOpenChange,
}: CorrectionFormProps) {
  if (stale) {
    const staleRows = staleDraftRows(kind, stale, showPlans);
    return (
      <div
        className="tavola-notice tavola-conflict"
        data-testid={`correction-stale-${testId}`}
        data-reason="head_conflict"
      >
        <p className="tavola-label">Correction draft is stale</p>
        <p>The story moved. This draft was not applied. Re-open Correct to edit the current head.</p>
        <dl className="tavola-dl">
          {staleRows.map((row) => (
            <div key={row.field}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        <div className="tavola-actions">
          <button
            type="button"
            data-testid={`correction-reopen-${testId}`}
            onClick={onReopen}
            disabled={locked}
          >
            Re-open correction
          </button>
        </div>
      </div>
    );
  }

  const fields = correctionFields(kind, { showPlans });
  const values = draft ? draft.values : baseValues;
  const inputBase = `tavola-correct-${testId}-`;
  const fieldsDisabled = formState.busy || locked;

  return (
    <details
      className="tavola-details"
      data-testid={`correction-details-${testId}`}
      open={open}
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
    >
      <summary>Correct</summary>
      <form
        className="tavola-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          onSave();
        }}
      >
        {fields.map((descriptor) => {
          const fieldId = `${inputBase}${descriptor.field}`;
          const value = values[descriptor.field] ?? baseValues[descriptor.field] ?? "";
          const testIdField = `correction-field-${testId}-${descriptor.field}`;
          if (descriptor.control === "select") {
            const options = fieldOptions(descriptor, baseValues);
            return (
              <div className="tavola-field" key={descriptor.field}>
                <label htmlFor={fieldId}>{descriptor.label}</label>
                <select
                  id={fieldId}
                  data-testid={testIdField}
                  value={value}
                  disabled={fieldsDisabled}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                    onChange(descriptor.field, event.target.value)
                  }
                >
                  {options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            );
          }
          if (descriptor.control === "textarea") {
            return (
              <div className="tavola-field" key={descriptor.field}>
                <label htmlFor={fieldId}>{descriptor.label}</label>
                <textarea
                  id={fieldId}
                  data-testid={testIdField}
                  value={value}
                  rows={descriptor.rows ?? 3}
                  maxLength={descriptor.maxLength}
                  disabled={fieldsDisabled}
                  onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                    onChange(descriptor.field, event.target.value)
                  }
                />
              </div>
            );
          }
          return (
            <div className="tavola-field" key={descriptor.field}>
              <label htmlFor={fieldId}>{descriptor.label}</label>
              <input
                id={fieldId}
                type="text"
                data-testid={testIdField}
                value={value}
                maxLength={descriptor.maxLength}
                disabled={fieldsDisabled}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onChange(descriptor.field, event.target.value)
                }
              />
            </div>
          );
        })}
        {formState.error ? (
          <ErrorBox
            title="The correction was not saved"
            error={formState.error}
            testId={`correction-error-${testId}`}
          />
        ) : null}
        {formState.message ? (
          <p className="tavola-muted" data-testid={`correction-message-${testId}`}>
            {formState.message}
          </p>
        ) : null}
        {locked ? (
          <p className="tavola-muted" data-testid={`correction-locked-${testId}`}>
            Unavailable while the running job finishes.
          </p>
        ) : null}
        <div className="tavola-actions">
          <button
            type="submit"
            className="tavola-primary"
            data-testid={`correction-save-${testId}`}
            disabled={formState.busy || locked}
          >
            {formState.busy ? "Saving..." : "Save correction"}
          </button>
        </div>
      </form>
    </details>
  );
}

// Stale drafts keep their non-plan values. Plan values are dropped as soon as
// plans are hidden or the head changes, so they never stay on screen.
function withoutStalePlanFields(drafts: Record<string, CorrectionDraft>): Record<string, CorrectionDraft> {
  const next: Record<string, CorrectionDraft> = {};
  for (const [key, draft] of Object.entries(drafts)) next[key] = withoutPlanFields(draft);
  return next;
}

export function CampaignView({
  campaignId,
  tab,
  headTurn,
  headRequestId,
  gmNotesOn,
  onGmNotesChange,
  openingPlan = null,
  playerName = null,
  traits = null,
  locked = false,
  onRefreshHead,
  onCorrectionCommitted,
  onAnnounce,
}: {
  campaignId: string;
  tab: CampaignTab;
  headTurn: TurnView;
  headRequestId: string | null;
  gmNotesOn: boolean;
  onGmNotesChange: (enabled: boolean) => void;
  openingPlan?: string | null;
  playerName?: string | null;
  traits?: CampaignTraits | null;
  locked?: boolean;
  onRefreshHead: () => Promise<CampaignDetailResponse | null>;
  onCorrectionCommitted?: (nextHeadTurnId: string) => Promise<void>;
  onAnnounce: (message: string) => void;
}) {
  const [plans, setPlans] = useState<TurnPlansView | null>(null);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<MappedError | null>(null);
  const currentHeadIdRef = useRef(headTurn.id);
  const previousHeadIdRef = useRef(headTurn.id);
  const plansRequestRef = useRef(0);
  const [drafts, setDrafts] = useState<Record<string, CorrectionDraft>>(() =>
    parseCorrectionDrafts(readSessionValue(correctionDraftsStorageKey(campaignId))),
  );
  const [staleDrafts, setStaleDrafts] = useState<Record<string, CorrectionDraft>>({});
  const [pendingSaves, setPendingSaves] = useState<Record<string, PendingCorrectionSave>>({});
  const [formStates, setFormStates] = useState<Record<string, FormState>>({});
  const [openForms, setOpenForms] = useState<Record<string, boolean>>({});

  useEffect(() => {
    writeSessionValue(
      correctionDraftsStorageKey(campaignId),
      Object.keys(drafts).length > 0 ? serializeCorrectionDrafts(drafts) : null,
    );
  }, [drafts, campaignId]);

  const loadPlans = async () => {
    const requestToken = plansRequestRef.current + 1;
    plansRequestRef.current = requestToken;
    setPlansLoading(true);
    setPlansError(null);
    setPlans(null);
    try {
      const result = await getPlans(campaignId);
      if (plansRequestRef.current !== requestToken) return;
      const tied = plansForHead(result, currentHeadIdRef.current);
      if (!tied) {
        setPlans(null);
        setPlansError(clientError("GM notes changed with the story. Try again."));
      } else {
        setPlans(tied);
      }
    } catch (error: unknown) {
      if (plansRequestRef.current !== requestToken) return;
      setPlans(null);
      setPlansError(toMappedError(error));
    } finally {
      if (plansRequestRef.current === requestToken) setPlansLoading(false);
    }
  };

  useEffect(() => {
    const headChanged = previousHeadIdRef.current !== headTurn.id;
    previousHeadIdRef.current = headTurn.id;
    currentHeadIdRef.current = headTurn.id;
    plansRequestRef.current += 1;
    setPlans(null);
    setPlansLoading(false);
    setPlansError(null);
    if (headChanged) {
      setPendingSaves({});
      setOpenForms({});
      setFormStates({});
      setDrafts((previous) => {
        const next: Record<string, CorrectionDraft> = {};
        for (const draft of Object.values(previous)) {
          if (draft.headTurnId !== headTurn.id) continue;
          next[correctionDraftKey(draft.headTurnId, draft.kind, draft.id)] = draft;
        }
        return next;
      });
    }
    setStaleDrafts((previous) => withoutStalePlanFields(previous));
    if (gmNotesOn) void loadPlans();
  }, [headTurn.id, gmNotesOn]);

  const currentPlans = gmNotesOn ? plansForHead(plans, headTurn.id) : null;
  const showPlans = currentPlans !== null;
  const gating = correctionGating(gmNotesOn);

  const toggleGmNotes = () => {
    onGmNotesChange(!gmNotesOn);
  };

  const snapshot = headTurn.stateAfter;
  const dueLine = worldDueLine(snapshot);
  const storyLine = worldStoryLine(snapshot);

  const npcLabel = (id: string): string => {
    if (id === "player") return playerPresentLabel(playerName);
    const npc = snapshot.npcs.find((entry) => entry.id === id);
    return npc ? npcDisplayLabel(npc) : id;
  };

  const pressureLabel = (id: string): string => {
    const pressure = currentPlans?.pressures.find((entry) => entry.id === id);
    if (pressure) return `${pressure.name} (${pressure.id})`;
    return pressureDisplayName(id, currentPlans?.pressures ?? []);
  };

  const factAboutLabel = (id: string): string => {
    const npc = snapshot.npcs.find((entry) => entry.id === id);
    if (npc) return npcDisplayLabel(npc);
    const pressure = currentPlans?.pressures.find((entry) => entry.id === id);
    if (pressure) return `${pressure.name} (${pressure.id})`;
    const quest = snapshot.quests.find((entry) => entry.id === id);
    if (quest) return `${quest.title} (${quest.id})`;
    if (id === "player") return playerPresentLabel(playerName);
    return id;
  };

  const fieldOptions = (
    descriptor: CorrectionFieldDescriptor,
    baseValues: Record<string, string>,
  ): Array<{ value: string; label: string }> => {
    if (descriptor.optionSource === "questStatus") {
      return correctionStatusOptions("quest", baseValues.status ?? "").map((value) => ({
        value,
        label: playerQuestStatusLabel(value),
      }));
    }
    if (descriptor.optionSource === "pressureStatus") {
      return correctionStatusOptions("pressure", baseValues.status ?? "").map((value) => ({
        value,
        label: capitalize(value),
      }));
    }
    if (descriptor.optionSource === "factStatus") {
      return correctionStatusOptions("fact", baseValues.status ?? "").map((value) => ({
        value,
        label: capitalize(value),
      }));
    }
    if (descriptor.optionSource === "factKind") return correctionFactKindOptions();
    if (descriptor.optionSource === "timePart") {
      return descriptor.optional === true
        ? [{ value: "", label: "None" }, ...correctionTimePartOptions()]
        : correctionTimePartOptions();
    }
    if (descriptor.optionSource === "yesNo") {
      return [
        { value: "true", label: "Yes" },
        { value: "false", label: "No" },
      ];
    }
    if (descriptor.optionSource === "giver") {
      return [
        { value: "", label: "None" },
        ...snapshot.npcs.map((npc) => ({ value: npc.id, label: npcDisplayLabel(npc) })),
      ];
    }
    if (descriptor.optionSource === "pressureId") {
      return [
        { value: "", label: "None" },
        ...(currentPlans?.pressures ?? []).map((pressure) => ({
          value: pressure.id,
          label: `${pressure.name} (${pressure.id})`,
        })),
      ];
    }
    return [];
  };

  const updateDraft = (
    kind: CorrectionRecordKind,
    id: string,
    baseValues: Record<string, string>,
    field: string,
    value: string,
  ) => {
    const key = correctionDraftKey(headTurn.id, kind, id);
    setDrafts((previous) => {
      const next = applyCorrectionFieldChange(
        getCorrectionDraft(previous, headTurn.id, kind, id),
        { headTurnId: headTurn.id, headRequestId: headRequestId ?? "", kind, id },
        baseValues,
        field,
        value,
      );
      const updated = { ...previous };
      if (next) {
        updated[key] = next;
      } else {
        delete updated[key];
      }
      return updated;
    });
  };

  const setFormState = (recordKey: string, state: FormState) => {
    setFormStates((previous) => ({ ...previous, [recordKey]: state }));
  };

  const saveCorrection = async (
    kind: CorrectionRecordKind,
    id: string,
    baseValues: Record<string, string>,
  ) => {
    const recordKey = correctionRecordKey(kind, id);
    if (locked) {
      setFormState(recordKey, {
        busy: false,
        error: clientError("Wait for the running job to finish before saving a correction."),
        message: null,
      });
      return;
    }
    if (!headRequestId) {
      setFormState(recordKey, {
        busy: false,
        error: clientError("The campaign head is not ready for a correction."),
        message: null,
      });
      return;
    }
    const draft = getCorrectionDraft(drafts, headTurn.id, kind, id);
    const blockReason = correctionSaveBlockReason(kind, draft, showPlans);
    if (blockReason) {
      setFormState(recordKey, { busy: false, error: clientError(blockReason), message: null });
      return;
    }
    const currentValues = draft ? draft.values : baseValues;
    const edit = buildCorrectionEdit(kind, id, baseValues, currentValues, { showPlans });
    if (!edit) {
      setFormState(recordKey, { busy: false, error: null, message: "No changes to save." });
      return;
    }
    // An edit exists only when a draft holds a changed field.
    if (!draft) return;
    const payloadKey = JSON.stringify({ expectedHeadRequestId: headRequestId, edits: [edit] });
    let requestId: string;
    let pending: PendingCorrectionSave;
    try {
      const resolved = nextCorrectionRequestId(pendingSaves[recordKey] ?? null, payloadKey, () =>
        generateRequestId(),
      );
      requestId = resolved.requestId;
      pending = resolved.pending;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "A request id could not be created.";
      setFormState(recordKey, { busy: false, error: clientError(message), message: null });
      return;
    }
    setPendingSaves((previous) => ({ ...previous, [recordKey]: pending }));
    setFormState(recordKey, { busy: true, error: null, message: null });
    const failedDraft: CorrectionDraft = draft;
    try {
      const result = await startCorrection(campaignId, {
        requestId,
        expectedHeadRequestId: headRequestId,
        edits: [edit],
      });
      if (result.status !== "committed") throw new Error("The correction was not saved.");
      setPendingSaves((previous) => {
        const next = { ...previous };
        delete next[recordKey];
        return next;
      });
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[correctionDraftKey(headTurn.id, kind, id)];
        return next;
      });
      setStaleDrafts((previous) => {
        const next = { ...previous };
        delete next[recordKey];
        return next;
      });
      setFormState(recordKey, { busy: false, error: null, message: "Correction saved." });
      onAnnounce("Correction saved.");
      if (onCorrectionCommitted) await onCorrectionCommitted(result.turnId);
      else await onRefreshHead();
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      // An unknown result or a network failure keeps the request id, so the next
      // Save replays the same request instead of applying the correction again.
      if (!keepsPendingCorrectionRequest(mapped)) {
        setPendingSaves((previous) => {
          const next = { ...previous };
          delete next[recordKey];
          return next;
        });
      }
      if (mapped.kind === "head_conflict") {
        setStaleDrafts((previous) => ({ ...previous, [recordKey]: failedDraft }));
        setOpenForms((previous) => ({ ...previous, [recordKey]: false }));
        setFormState(recordKey, { busy: false, error: null, message: null });
        onAnnounce("The story moved. Re-open Correct to edit the new head.");
        await onRefreshHead();
      } else {
        setFormState(recordKey, { busy: false, error: mapped, message: null });
        onAnnounce(`The correction was not saved. ${clipText(mapped.message)}`);
      }
    }
  };

  const reopenCorrection = (recordKey: string) => {
    setStaleDrafts((previous) => {
      const next = { ...previous };
      delete next[recordKey];
      return next;
    });
    setOpenForms((previous) => ({ ...previous, [recordKey]: true }));
    setFormStates((previous) => {
      const next = { ...previous };
      delete next[recordKey];
      return next;
    });
  };

  const renderCorrection = (kind: CorrectionRecordKind, id: string, baseValues: Record<string, string>) => {
    const recordKey = correctionRecordKey(kind, id);
    const testId = correctionRecordTestId(kind, id);
    const draft = getCorrectionDraft(drafts, headTurn.id, kind, id);
    return (
      <CorrectionForm
        key={recordKey}
        kind={kind}
        recordKey={recordKey}
        testId={testId}
        baseValues={baseValues}
        draft={draft}
        showPlans={showPlans}
        open={openForms[recordKey] === true}
        formState={formStates[recordKey] ?? EMPTY_FORM_STATE}
        stale={staleDrafts[recordKey] ?? null}
        locked={locked}
        fieldOptions={fieldOptions}
        onChange={(field, value) => updateDraft(kind, id, baseValues, field, value)}
        onSave={() => void saveCorrection(kind, id, baseValues)}
        onReopen={() => reopenCorrection(recordKey)}
        onOpenChange={(open) => setOpenForms((previous) => ({ ...previous, [recordKey]: open }))}
      />
    );
  };

  const tabTitle =
    tab === "people" ? "People" : tab === "quests" ? "Quests" : tab === "world" ? "World" : "Facts";
  const headingId = `tavola-campaign-${tab}-heading`;
  const planPendingMove = showPlans ? (currentPlans?.pendingMove ?? null) : null;
  const planCauseLog = showPlans ? (currentPlans?.causeLog ?? []) : [];
  const recentCauses = recentCauseEntries(planCauseLog, currentPlans?.pressures ?? []);

  return (
    <section className="tavola-section" aria-labelledby={headingId} data-testid={`campaign-${tab}`}>
      <div className="tavola-header">
        <h3 id={headingId}>{tabTitle}</h3>
        <div className="tavola-actions">
          <button
            type="button"
            data-testid="gm-notes-toggle"
            aria-pressed={gmNotesOn}
            onClick={toggleGmNotes}
          >
            {gmNotesOn ? "Hide GM notes" : "Show GM notes"}
          </button>
        </div>
      </div>
      {plansLoading ? <p data-testid="plans-loading">Loading GM notes.</p> : null}
      {plansError ? (
        <ErrorBox title="Could not load GM notes" error={plansError} testId="plans-error">
          <div className="tavola-actions">
            <button type="button" data-testid="plans-retry" onClick={() => void loadPlans()}>
              Retry GM notes
            </button>
          </div>
        </ErrorBox>
      ) : null}
      {gmNotesOn && currentPlans ? (
        <PitchHistorySection
          entries={currentPlans.pitchHistory}
          openingPlan={openingPlan}
          testIdPrefix="campaign"
        />
      ) : null}

      {tab === "people" ? (
        snapshot.npcs.length === 0 ? (
          <p className="tavola-muted" data-testid="people-empty">
            No characters are recorded.
          </p>
        ) : (
          <ul className="tavola-card-list" data-testid="people-list">
            {snapshot.npcs.map((npc) => {
              const plan = currentPlans?.npcs.find((entry) => entry.id === npc.id);
              const present = snapshot.scene.presentIds.includes(npc.id);
              const baseValues = npcBaseValues(npc, plan, showPlans);
              return (
                <li className="tavola-card" key={npc.id} data-testid="npc-record" data-record-id={npc.id}>
                  <h4>{npcDisplayLabel(npc)}</h4>
                  <span className="tavola-label" data-testid="npc-presence">
                    {present ? "In the scene" : "Not in the scene"}
                  </span>
                  <p>
                    <span className="tavola-label">Role:</span> {display(npc.role)}
                  </p>
                  <p>
                    <span className="tavola-label">Summary:</span> {display(npc.summary)}
                  </p>
                  <p>
                    <span className="tavola-label">Appearance:</span> {display(npc.appearance)}
                  </p>
                  <p>
                    <span className="tavola-label">Speech:</span> {display(npc.speech)}
                  </p>
                  <p>
                    <span className="tavola-label">Status:</span> {npc.status}
                  </p>
                  {showPlans ? (
                    <div data-testid="npc-plan">
                      <p>
                        <span className="tavola-label">Want:</span> {plan?.want ?? "No plan recorded."}
                      </p>
                      <p>
                        <span className="tavola-label">Next action:</span>{" "}
                        {plan?.nextAction ?? "No plan recorded."}
                      </p>
                      <p data-testid="npc-knows">
                        <span className="tavola-label">Knows:</span>{" "}
                        {plan?.knows && plan.knows.length > 0 ? plan.knows.join("; ") : "None recorded."}
                      </p>
                    </div>
                  ) : null}
                  {renderCorrection("npc", npc.id, baseValues)}
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      {tab === "quests"
        ? (() => {
            const groups = groupQuestsByStatus(snapshot.quests);
            const renderQuest = (quest: TurnView["stateAfter"]["quests"][number]) => {
              const linkedPressureId =
                currentPlans?.quests?.find((entry) => entry.id === quest.id)?.pressureId ?? "";
              const baseValues: Record<string, string> = {
                title: quest.title,
                objective: quest.objective,
                stakes: quest.stakes ?? "",
                status: quest.status,
                giver: quest.giverId ?? "",
                involved: quest.involvedIds.join(", "),
                pressureId: linkedPressureId,
                dueDay: quest.due ? String(quest.due.day) : "",
                duePart: quest.due ? quest.due.part : "",
              };
              const involvedNames =
                quest.involvedIds.length > 0 ? quest.involvedIds.map(npcLabel).join(", ") : "None";
              return (
                <li
                  className="tavola-card"
                  key={quest.id}
                  data-testid="quest-record"
                  data-record-id={quest.id}
                >
                  <h4>
                    {quest.title} <span className="tavola-muted">({quest.id})</span>
                  </h4>
                  <p>
                    <span className="tavola-label">Kind:</span> {quest.kind}
                  </p>
                  <p>
                    <span className="tavola-label">Status:</span> {playerQuestStatusLabel(quest.status)}
                  </p>
                  <p>
                    <span className="tavola-label">Objective:</span> {quest.objective}
                  </p>
                  <p>
                    <span className="tavola-label">Stakes:</span> {display(quest.stakes)}
                  </p>
                  <p>
                    <span className="tavola-label">Giver:</span>{" "}
                    {quest.giverId ? npcLabel(quest.giverId) : "None"}
                  </p>
                  <p>
                    <span className="tavola-label">Involved:</span> {involvedNames}
                  </p>
                  {quest.due ? (
                    <p>
                      <span className="tavola-label">Due:</span> {dueTimeLabel(quest.due)}
                    </p>
                  ) : null}
                  {renderCorrection("quest", quest.id, baseValues)}
                </li>
              );
            };
            if (groups.leads.length === 0 && groups.quests.length === 0) {
              return (
                <p className="tavola-muted" data-testid="quests-empty">
                  No leads or quests are recorded.
                </p>
              );
            }
            return (
              <>
                <section aria-labelledby="tavola-leads-heading" data-testid="leads-section">
                  <h4 id="tavola-leads-heading">Leads</h4>
                  {groups.leads.length === 0 ? (
                    <p className="tavola-muted" data-testid="leads-empty">
                      No leads are recorded.
                    </p>
                  ) : (
                    <ul className="tavola-card-list" data-testid="leads-list">
                      {groups.leads.map((quest) => renderQuest(quest))}
                    </ul>
                  )}
                </section>
                <section aria-labelledby="tavola-quests-heading" data-testid="quests-section">
                  <h4 id="tavola-quests-heading">Quests</h4>
                  {groups.quests.length === 0 ? (
                    <p className="tavola-muted" data-testid="quests-empty">
                      No quests are recorded.
                    </p>
                  ) : (
                    <ul className="tavola-card-list" data-testid="quests-list">
                      {groups.quests.map((quest) => renderQuest(quest))}
                    </ul>
                  )}
                </section>
              </>
            );
          })()
        : null}

      {tab === "world" ? (
        <>
          <ul className="tavola-card-list" data-testid="world-list">
            <li className="tavola-card" data-testid="scene-record">
              <h4>Scene</h4>
              <p data-testid="scene-time">
                <span className="tavola-label">Time:</span> {sceneTimeLabel(snapshot.scene.time)}
              </p>
              {storyLine ? <p data-testid="story-line">{storyLine}</p> : null}
              <p>
                <span className="tavola-label">Location:</span> {snapshot.scene.location}
              </p>
              <p>
                <span className="tavola-label">Present:</span>{" "}
                {snapshot.scene.presentIds.length > 0
                  ? snapshot.scene.presentIds.map(npcLabel).join(", ")
                  : "Nobody"}
              </p>
              <p data-testid="carrying-line">
                <span className="tavola-label">Carrying:</span> {carryingSummary(snapshot.facts)}
              </p>
              <p data-testid="traits-line">{playerTraitsLine(traits)}</p>
              {dueLine ? <p data-testid="due-line">{dueLine}</p> : null}
              {renderCorrection("scene", "", {
                location: snapshot.scene.location,
                presentIds: snapshot.scene.presentIds.join(", "),
                day: String(snapshot.scene.time.day),
                part: snapshot.scene.time.part,
              })}
            </li>
            {!gmNotesOn && gating.worldHint ? (
              <li className="tavola-muted" data-testid="world-gm-notes-hint">
                {gating.worldHint}
              </li>
            ) : null}
            {gmNotesOn && currentPlans ? (
              <>
                {planPendingMove ? (
                  <li className="tavola-card" data-testid="pending-move-plan">
                    <h4>Pending move</h4>
                    <p>{planPendingMove.text}</p>
                    <p>
                      <span className="tavola-label">Pressure:</span>{" "}
                      {pressureLabel(planPendingMove.pressureId)}
                    </p>
                  </li>
                ) : null}
                {currentPlans.move ? (
                  <li className="tavola-card" data-testid="gm-head-move">
                    <h4>Head move</h4>
                    <p>
                      <span className="tavola-label">Pressure:</span>{" "}
                      {pressureLabel(currentPlans.move.pressureId)}
                    </p>
                    <p>
                      <span className="tavola-label">Outcome:</span> {currentPlans.move.outcome}
                    </p>
                    <p>
                      <span className="tavola-label">Delivery:</span> {currentPlans.move.delivery} of 2
                    </p>
                    <p data-testid="gm-head-move-text">
                      <span className="tavola-label">Text:</span> {currentPlans.move.text}
                    </p>
                    {turnMoveLine(currentPlans.move, currentPlans.pressures) ? (
                      <p className="tavola-muted">
                        {turnMoveLine(currentPlans.move, currentPlans.pressures)}
                      </p>
                    ) : null}
                  </li>
                ) : null}
                {currentPlans.pendingCheck ? (
                  <li className="tavola-card" data-testid="gm-pending-check">
                    <h4>Pending check</h4>
                    {checkTierLabel(currentPlans.pendingCheck.tier) ? (
                      <p>
                        <span className="tavola-label">Tier:</span>{" "}
                        {checkTierLabel(currentPlans.pendingCheck.tier)}
                      </p>
                    ) : null}
                    <p>
                      <span className="tavola-label">Dice:</span> {currentPlans.pendingCheck.count}d
                      {currentPlans.pendingCheck.sides}
                    </p>
                    <p data-testid="gm-check-threshold-success">
                      <span className="tavola-label">Success at:</span>{" "}
                      {currentPlans.pendingCheck.thresholds.successAt} or higher
                    </p>
                    <p data-testid="gm-check-back-off">
                      Back off: {currentPlans.pendingCheck.backOff === "none" ? "not allowed" : "allowed"}
                    </p>
                    {currentPlans.pendingCheck.onBackOff ? (
                      <p data-testid="gm-check-on-back-off">
                        <span className="tavola-label">Backing off:</span>{" "}
                        {currentPlans.pendingCheck.onBackOff}
                      </p>
                    ) : null}
                    {currentPlans.pendingCheck.pressureId ? (
                      <p data-testid="gm-check-pressure">
                        <span className="tavola-label">Linked pressure:</span>{" "}
                        {pressureLabel(currentPlans.pendingCheck.pressureId)}
                      </p>
                    ) : null}
                  </li>
                ) : null}
                <li className="tavola-card" data-testid="world-causes">
                  <h4>Recent causes</h4>
                  {recentCauses.length === 0 ? (
                    <p className="tavola-muted" data-testid="world-causes-empty">
                      No clock changes are recorded.
                    </p>
                  ) : (
                    <ul className="tavola-notice-list" data-testid="world-cause-list">
                      {recentCauses.map((entry, index) => (
                        <li
                          key={`${entry.storyPoint}:${entry.pressureId}:${entry.ref}:${entry.cause}:${index}`}
                          data-testid="world-cause-entry"
                        >
                          {entry.text}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
                {(currentPlans.carriedEvents ?? []).length > 0 ? (
                  <li className="tavola-card" data-testid="gm-carried-events">
                    <h4>Carried events</h4>
                    <ul className="tavola-notice-list">
                      {(currentPlans.carriedEvents ?? []).map((event, index) => (
                        <li key={`${event.kind}:${event.ref}:${index}`}>
                          {event.kind === "pressure_triggered"
                            ? `${pressureLabel(event.pressureId)}: ${event.consequence ?? ""}`
                            : `${pressureLabel(event.pressureId)}: ${event.text ?? ""}`}
                        </li>
                      ))}
                    </ul>
                  </li>
                ) : null}
                {currentPlans.plan ? (
                  <li className="tavola-card" data-testid="story-plan-card">
                    <details className="tavola-details" data-testid="story-plan">
                      <summary>Story plan (spoilers)</summary>
                      <div className="tavola-stack">
                        <p>
                          <span className="tavola-label">Hook:</span> {display(currentPlans.plan.hook)}
                        </p>
                        <p>
                          <span className="tavola-label">Opening:</span> {display(currentPlans.plan.opening)}
                        </p>
                        <p>
                          <span className="tavola-label">Acts:</span> {currentPlans.plan.actCount} ·{" "}
                          <span className="tavola-label">Idle acts:</span> {currentPlans.plan.idleActs} ·{" "}
                          <span className="tavola-label">Chapter:</span> {currentPlans.plan.chapter ?? 1} ·{" "}
                          <span className="tavola-label">Main vacant:</span>{" "}
                          {currentPlans.plan.mainVacant ? "yes" : "no"} ·{" "}
                          <span className="tavola-label">Finale idle acts:</span>{" "}
                          {currentPlans.plan.finaleIdleActs ?? 0} ·{" "}
                          <span className="tavola-label">Conclusion due:</span>{" "}
                          {currentPlans.plan.mainConclusionDue ? "yes" : "no"}
                        </p>
                        {currentPlans.plan.pendingChapterEnd ? (
                          <p>
                            <span className="tavola-label">Pending chapter end:</span>{" "}
                            {currentPlans.plan.pendingChapterEnd}
                          </p>
                        ) : null}
                        {currentPlans.plan.lastReplanAttemptStoryPoint === null ? null : (
                          <p>
                            <span className="tavola-label">Last failed replan:</span> story point{" "}
                            {currentPlans.plan.lastReplanAttemptStoryPoint}
                          </p>
                        )}
                        <ul className="tavola-notice-list" data-testid="story-plan-threads">
                          {currentPlans.plan.threads.map((thread) => (
                            <li key={thread.id} data-testid={`story-plan-thread-${thread.id}`}>
                              <span className="tavola-label">
                                {thread.id}: {thread.title}
                              </span>
                              <p>Objective: {thread.objective}</p>
                              <p>Lead: {thread.lead}</p>
                              {thread.contact ? <p>Contact: {thread.contact}</p> : null}
                              <p>Secret: {thread.secret}</p>
                              {thread.turn ? <p>Turn: {thread.turn}</p> : null}
                              {thread.conclusion ? <p>Conclusion: {thread.conclusion}</p> : null}
                              {storyPlanCastLine(thread.cast) !== null ? (
                                <p data-testid={`story-plan-cast-${thread.id}`}>
                                  {storyPlanCastLine(thread.cast)}
                                </p>
                              ) : null}
                              <p className="tavola-muted">
                                Progress: story point {thread.lastProgressStoryPoint} · act{" "}
                                {thread.lastProgressAct} · pushes {thread.pushes} ·{" "}
                                {storyPlanThreadStartedLabel(thread.inPlay)} · stage {thread.stage ?? "open"}{" "}
                                · stage act {thread.stageAct ?? 0} · last push {thread.lastPushAct ?? 0} ·
                                conclusion act {thread.conclusionDeliveredAct ?? 0}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </details>
                  </li>
                ) : null}
                {currentPlans.pressures.length === 0 ? (
                  <li className="tavola-muted" data-testid="pressures-empty">
                    No pressures are recorded.
                  </li>
                ) : (
                  currentPlans.pressures.map((pressure) => {
                    const baseValues = pressureCorrectionBaseValues(pressure);
                    return (
                      <li
                        className="tavola-card"
                        key={pressure.id}
                        data-testid="pressure-record"
                        data-record-id={pressure.id}
                      >
                        <h4>
                          {pressure.name} <span className="tavola-muted">({pressure.id})</span>
                        </h4>
                        <p>
                          <span className="tavola-label">Sign:</span> {pressure.sign}
                        </p>
                        <p>
                          <span className="tavola-label">Status:</span> {pressure.status}
                        </p>
                        <p data-testid="pressure-clock">{formatPressureClock(pressure.clock)}</p>
                        <div data-testid="pressure-plan">
                          <p>
                            <span className="tavola-label">Goal:</span> {pressure.goal}
                          </p>
                          <p>
                            <span className="tavola-label">Consequence:</span> {pressure.consequence}
                          </p>
                          <div data-testid="pressure-moves">
                            <span className="tavola-label">Moves:</span>
                            <ol className="tavola-list">
                              {(pressure.moves ?? []).map((move, index) => (
                                <li key={`${pressure.id}:move:${index}`}>{move}</li>
                              ))}
                            </ol>
                          </div>
                          <p>
                            <span className="tavola-label">Cadence:</span> {pressure.cadence}
                          </p>
                          <p>
                            <span className="tavola-label">Last move:</span> story point{" "}
                            {pressure.lastMoveStoryPoint}
                          </p>
                          <p>
                            <span className="tavola-label">Last nudge:</span>{" "}
                            {pressure.nudgedStoryPoint === null
                              ? "None"
                              : `story point ${pressure.nudgedStoryPoint}`}
                          </p>
                        </div>
                        {renderCorrection("pressure", pressure.id, baseValues)}
                      </li>
                    );
                  })
                )}
              </>
            ) : null}
          </ul>
        </>
      ) : null}

      {tab === "facts"
        ? (() => {
            const factSource =
              showPlans && Array.isArray(currentPlans?.facts) ? currentPlans.facts : snapshot.facts;
            const activeFacts = factSource.filter((fact) => fact.status === "active");
            const closedFacts = factSource.filter((fact) => fact.status !== "active");
            if (activeFacts.length === 0 && closedFacts.length === 0) {
              return (
                <p className="tavola-muted" data-testid="facts-empty">
                  No facts are recorded.
                </p>
              );
            }
            return (
              <>
                {activeFacts.length === 0 ? (
                  <p className="tavola-muted" data-testid="active-facts-empty">
                    No active facts are recorded.
                  </p>
                ) : (
                  <ul className="tavola-card-list" data-testid="active-facts-list">
                    {activeFacts.map((fact) => (
                      <li
                        className="tavola-card"
                        key={fact.id}
                        data-testid="fact-record"
                        data-record-id={fact.id}
                      >
                        <h4>
                          {fact.text} <span className="tavola-muted">({fact.id})</span>
                        </h4>
                        <p>
                          <span className="tavola-label">Kind:</span> {display(fact.kind)}
                        </p>
                        <p>
                          <span className="tavola-label">Status:</span> {fact.status}
                        </p>
                        {fact.aboutId ? (
                          <p>
                            <span className="tavola-label">About:</span> {factAboutLabel(fact.aboutId)}
                          </p>
                        ) : null}
                        {fact.due ? (
                          <p>
                            <span className="tavola-label">Due:</span> {dueTimeLabel(fact.due)}
                          </p>
                        ) : null}
                        {renderCorrection("fact", fact.id, {
                          text: fact.text,
                          kind: fact.kind ?? "",
                          status: fact.status,
                          dueDay: fact.due ? String(fact.due.day) : "",
                          duePart: fact.due ? fact.due.part : "",
                        })}
                      </li>
                    ))}
                  </ul>
                )}
                {closedFacts.length > 0 ? (
                  <details
                    className="tavola-details"
                    data-testid="closed-facts"
                    open={showPlans ? true : undefined}
                  >
                    <summary>Closed facts ({closedFacts.length})</summary>
                    <ul className="tavola-card-list">
                      {closedFacts.map((fact) => (
                        <li
                          className="tavola-card"
                          key={fact.id}
                          data-testid="closed-fact-record"
                          data-record-id={fact.id}
                        >
                          <p>{fact.text}</p>
                          <p className="tavola-muted">
                            {fact.kind ? `${fact.kind} | ` : ""}
                            {fact.status}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            );
          })()
        : null}
    </section>
  );
}
