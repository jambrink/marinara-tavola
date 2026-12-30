import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  getPlans,
  startCorrection,
  toMappedError,
  type PublicWorldSnapshot,
  type TurnPlansView,
} from "../api.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  applyCorrectionFieldChange,
  buildCorrectionEdit,
  clientError,
  clipText,
  correctionDraftKey,
  correctionDraftsStorageKey,
  correctionFactKindOptions,
  correctionFields,
  correctionRecordTestId,
  correctionSaveBlockReason,
  correctionStatusOptions,
  correctionTimePartOptions,
  generateRequestId,
  getCorrectionDraft,
  keepsPendingCorrectionRequest,
  nextCorrectionRequestId,
  npcDisplayLabel,
  parseCorrectionDrafts,
  plansForHead,
  playerQuestStatusLabel,
  serializeCorrectionDrafts,
  staleDraftRows,
  type CorrectionDraft,
  type CorrectionFieldDescriptor,
  type CorrectionRecordKind,
  type MappedError,
  type PendingCorrectionSave,
} from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

interface FormState {
  busy: boolean;
  error: MappedError | null;
  message: string | null;
}

const EMPTY_FORM_STATE: FormState = { busy: false, error: null, message: null };

function capitalize(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export interface CorrectionDrawerTarget {
  kind: CorrectionRecordKind;
  id: string;
  label: string;
}

export interface CorrectionDrawerBodyProps {
  campaignId: string;
  headTurnId: string;
  headRequestId: string | null;
  snapshot: PublicWorldSnapshot;
  target: CorrectionDrawerTarget;
  gmNotesOn: boolean;
  locked: boolean;
  onCorrectionCommitted: (nextHeadTurnId: string) => Promise<void>;
  onRefreshHead: () => Promise<unknown>;
  onAnnounce: (message: string) => void;
}

// Builds the base field values for one correction target from the head
// snapshot. Mirrors the builders in CampaignView so point-of-use and Records
// corrections edit the same fields.
export function correctionBaseValuesForTarget(
  kind: CorrectionRecordKind,
  id: string,
  snapshot: PublicWorldSnapshot,
  plans: TurnPlansView | null,
  showPlans: boolean,
): Record<string, string> | null {
  if (kind === "scene") {
    return {
      location: snapshot.scene.location,
      presentIds: snapshot.scene.presentIds.join(", "),
      day: String(snapshot.scene.time.day),
      part: snapshot.scene.time.part,
    };
  }
  if (kind === "npc") {
    const npc = snapshot.npcs.find((entry) => entry.id === id);
    if (!npc) return null;
    const plan = plans?.npcs?.find((entry) => entry.id === id);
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
  if (kind === "quest") {
    const quest = snapshot.quests.find((entry) => entry.id === id);
    if (!quest) return null;
    const linkedPressureId = plans?.quests?.find((entry) => entry.id === id)?.pressureId ?? "";
    return {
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
  }
  if (kind === "fact") {
    const fact = snapshot.facts.find((entry) => entry.id === id);
    if (!fact) return null;
    return {
      text: fact.text,
      kind: fact.kind ?? "",
      status: fact.status,
      dueDay: fact.due ? String(fact.due.day) : "",
      duePart: fact.due ? fact.due.part : "",
    };
  }
  if (kind === "pressure") {
    const pressure = plans?.pressures?.find((entry) => entry.id === id);
    if (!pressure) return null;
    return {
      name: pressure.name,
      sign: pressure.sign,
      status: pressure.status,
      goal: pressure.goal,
      consequence: pressure.consequence,
    };
  }
  return null;
}

// A single correction form rendered inside a drawer. It shares the session
// draft storage and the save/conflict behavior with the Records correction
// forms, so a draft started here appears there and vice versa. The form is
// always open; the drawer close button dismisses it.
export function CorrectionDrawerBody({
  campaignId,
  headTurnId,
  headRequestId,
  snapshot,
  target,
  gmNotesOn,
  locked,
  onCorrectionCommitted,
  onRefreshHead,
  onAnnounce,
}: CorrectionDrawerBodyProps) {
  const { kind, id } = target;
  const testId = correctionRecordTestId(kind, id);

  const [plans, setPlans] = useState<TurnPlansView | null>(null);
  const [plansLoading, setPlansLoading] = useState(false);
  const plansRequestRef = useRef(0);
  const currentHeadIdRef = useRef(headTurnId);

  const [drafts, setDrafts] = useState<Record<string, CorrectionDraft>>(() =>
    parseCorrectionDrafts(readSessionValue(correctionDraftsStorageKey(campaignId))),
  );
  const [staleDraft, setStaleDraft] = useState<CorrectionDraft | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingCorrectionSave | null>(null);
  const [formState, setFormState] = useState<FormState>(EMPTY_FORM_STATE);

  useEffect(() => {
    writeSessionValue(
      correctionDraftsStorageKey(campaignId),
      Object.keys(drafts).length > 0 ? serializeCorrectionDrafts(drafts) : null,
    );
  }, [drafts, campaignId]);

  // Load GM plans when notes are on, mirroring CampaignView. Plan fields stay
  // hidden and unsaveable until plans for this head arrive.
  useEffect(() => {
    const headChanged = currentHeadIdRef.current !== headTurnId;
    currentHeadIdRef.current = headTurnId;
    plansRequestRef.current += 1;
    setPlans(null);
    if (headChanged) {
      setPendingSave(null);
      setFormState(EMPTY_FORM_STATE);
      setStaleDraft(null);
      setDrafts((previous) => {
        const next: Record<string, CorrectionDraft> = {};
        for (const draft of Object.values(previous)) {
          if (draft.headTurnId !== headTurnId) continue;
          next[correctionDraftKey(draft.headTurnId, draft.kind, draft.id)] = draft;
        }
        return next;
      });
    }
    if (!gmNotesOn) {
      setPlansLoading(false);
      return;
    }
    const requestToken = plansRequestRef.current;
    setPlansLoading(true);
    void (async () => {
      try {
        const result = await getPlans(campaignId);
        if (plansRequestRef.current !== requestToken) return;
        const tied = plansForHead(result, headTurnId);
        setPlans(tied);
      } catch {
        if (plansRequestRef.current === requestToken) setPlans(null);
      } finally {
        if (plansRequestRef.current === requestToken) setPlansLoading(false);
      }
    })();
  }, [headTurnId, gmNotesOn, campaignId]);

  const currentPlans = gmNotesOn ? plansForHead(plans, headTurnId) : null;
  const showPlans = currentPlans !== null;
  const baseValues = correctionBaseValuesForTarget(kind, id, snapshot, currentPlans, showPlans);
  const draft = getCorrectionDraft(drafts, headTurnId, kind, id);

  const fieldOptions = (
    descriptor: CorrectionFieldDescriptor,
    base: Record<string, string>,
  ): Array<{ value: string; label: string }> => {
    if (descriptor.optionSource === "questStatus") {
      return correctionStatusOptions("quest", base.status ?? "").map((value) => ({
        value,
        label: playerQuestStatusLabel(value),
      }));
    }
    if (descriptor.optionSource === "pressureStatus") {
      return correctionStatusOptions("pressure", base.status ?? "").map((value) => ({
        value,
        label: capitalize(value),
      }));
    }
    if (descriptor.optionSource === "factStatus") {
      return correctionStatusOptions("fact", base.status ?? "").map((value) => ({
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

  const updateDraft = (field: string, value: string) => {
    if (!baseValues) return;
    const key = correctionDraftKey(headTurnId, kind, id);
    setDrafts((previous) => {
      const next = applyCorrectionFieldChange(
        getCorrectionDraft(previous, headTurnId, kind, id),
        { headTurnId, headRequestId: headRequestId ?? "", kind, id },
        baseValues,
        field,
        value,
      );
      const updated = { ...previous };
      if (next) updated[key] = next;
      else delete updated[key];
      return updated;
    });
  };

  const saveCorrection = async () => {
    if (!baseValues) return;
    if (locked) {
      setFormState({
        busy: false,
        error: clientError("Wait for the running job to finish before saving a correction."),
        message: null,
      });
      return;
    }
    if (!headRequestId) {
      setFormState({
        busy: false,
        error: clientError("The campaign head is not ready for a correction."),
        message: null,
      });
      return;
    }
    const blockReason = correctionSaveBlockReason(kind, draft, showPlans);
    if (blockReason) {
      setFormState({ busy: false, error: clientError(blockReason), message: null });
      return;
    }
    const currentValues = draft ? draft.values : baseValues;
    const edit = buildCorrectionEdit(kind, id, baseValues, currentValues, { showPlans });
    if (!edit) {
      setFormState({ busy: false, error: null, message: "No changes to save." });
      return;
    }
    if (!draft) return;
    const payloadKey = JSON.stringify({ expectedHeadRequestId: headRequestId, edits: [edit] });
    let requestId: string;
    let pending: PendingCorrectionSave;
    try {
      const resolved = nextCorrectionRequestId(pendingSave, payloadKey, () => generateRequestId());
      requestId = resolved.requestId;
      pending = resolved.pending;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "A request id could not be created.";
      setFormState({ busy: false, error: clientError(message), message: null });
      return;
    }
    setPendingSave(pending);
    setFormState({ busy: true, error: null, message: null });
    const failedDraft: CorrectionDraft = draft;
    try {
      const result = await startCorrection(campaignId, {
        requestId,
        expectedHeadRequestId: headRequestId,
        edits: [edit],
      });
      if (result.status !== "committed") throw new Error("The correction was not saved.");
      setPendingSave(null);
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[correctionDraftKey(headTurnId, kind, id)];
        return next;
      });
      setStaleDraft(null);
      setFormState({ busy: false, error: null, message: "Correction saved." });
      onAnnounce("Correction saved.");
      await onCorrectionCommitted(result.turnId);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (!keepsPendingCorrectionRequest(mapped)) setPendingSave(null);
      if (mapped.kind === "head_conflict") {
        setStaleDraft(failedDraft);
        setFormState(EMPTY_FORM_STATE);
        onAnnounce("The story moved. Re-open Correct to edit the new head.");
        await onRefreshHead();
      } else {
        setFormState({ busy: false, error: mapped, message: null });
        onAnnounce(`The correction was not saved. ${clipText(mapped.message)}`);
      }
    }
  };

  const reopenCorrection = () => {
    setStaleDraft(null);
    setFormState(EMPTY_FORM_STATE);
  };

  if (!baseValues) {
    return (
      <p className="drawer-meta" data-testid={`correction-missing-${testId}`}>
        This record is not in the current head. Open Records to correct it there.
      </p>
    );
  }

  if (staleDraft) {
    const staleRows = staleDraftRows(kind, staleDraft, showPlans);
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
            onClick={reopenCorrection}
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
    <div className="correction-drawer-form" data-testid={`correction-drawer-${testId}`}>
      {plansLoading ? <p className="drawer-meta">Loading GM notes.</p> : null}
      <form
        className="tavola-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void saveCorrection();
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
                    updateDraft(descriptor.field, event.target.value)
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
                    updateDraft(descriptor.field, event.target.value)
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
                  updateDraft(descriptor.field, event.target.value)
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
    </div>
  );
}
