import type { ChangeEvent } from "react";
import type {
  PublicFactView,
  PublicNpcView,
  PublicQuestView,
  PublicSceneView,
  PublicWorldSnapshot,
  TurnPlansView,
} from "../api.ts";
import {
  correctionFactKindOptions,
  correctionFields,
  correctionStatusOptions,
  correctionTimePartOptions,
  npcDisplayLabel,
  playerQuestStatusLabel,
  pressureCorrectionBaseValues,
  staleDraftRows,
  type CorrectionDraft,
  type CorrectionFieldDescriptor,
  type CorrectionRecordKind,
  type MappedError,
} from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

export interface CorrectionFormState {
  busy: boolean;
  error: MappedError | null;
  message: string | null;
}

export const EMPTY_CORRECTION_FORM_STATE: CorrectionFormState = {
  busy: false,
  error: null,
  message: null,
};

export function capitalize(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export type CorrectionFieldOptionsFn = (
  descriptor: CorrectionFieldDescriptor,
  baseValues: Record<string, string>,
) => Array<{ value: string; label: string }>;

// Base field values for one correction target. Shared by the Records forms and
// the point-of-use correction drawer so both edit the same fields.
export function npcCorrectionBaseValues(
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

export function questCorrectionBaseValues(
  quest: PublicQuestView,
  linkedPressureId: string,
): Record<string, string> {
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

export function sceneCorrectionBaseValues(scene: PublicSceneView): Record<string, string> {
  return {
    location: scene.location,
    presentIds: scene.presentIds.join(", "),
    day: String(scene.time.day),
    part: scene.time.part,
  };
}

export function factCorrectionBaseValues(fact: PublicFactView): Record<string, string> {
  return {
    text: fact.text,
    kind: fact.kind ?? "",
    status: fact.status,
    dueDay: fact.due ? String(fact.due.day) : "",
    duePart: fact.due ? fact.due.part : "",
  };
}

// Builds the base field values for one correction target from the head
// snapshot, looking the record up by id. Returns null when the record is not
// in the current head. Plan fields are included only when plans for this head
// are shown.
export function correctionBaseValuesForTarget(
  kind: CorrectionRecordKind,
  id: string,
  snapshot: PublicWorldSnapshot,
  plans: TurnPlansView | null,
  showPlans: boolean,
): Record<string, string> | null {
  if (kind === "scene") {
    return sceneCorrectionBaseValues(snapshot.scene);
  }
  if (kind === "npc") {
    const npc = snapshot.npcs.find((entry) => entry.id === id);
    if (!npc) return null;
    const plan = plans?.npcs?.find((entry) => entry.id === id);
    return npcCorrectionBaseValues(npc, plan, showPlans);
  }
  if (kind === "quest") {
    const quest = snapshot.quests.find((entry) => entry.id === id);
    if (!quest) return null;
    const linkedPressureId = plans?.quests?.find((entry) => entry.id === id)?.pressureId ?? "";
    return questCorrectionBaseValues(quest, linkedPressureId);
  }
  if (kind === "fact") {
    const fact = snapshot.facts.find((entry) => entry.id === id);
    if (!fact) return null;
    return factCorrectionBaseValues(fact);
  }
  if (kind === "pressure") {
    const pressure = plans?.pressures?.find((entry) => entry.id === id);
    if (!pressure) return null;
    return pressureCorrectionBaseValues(pressure);
  }
  return null;
}

// Builds the field-options resolver shared by the Records correction forms and
// the point-of-use correction drawer. The resolver reads the head snapshot for
// NPC giver options and the head-tied GM plans for pressure options.
export function createCorrectionFieldOptions(
  snapshot: PublicWorldSnapshot,
  currentPlans: TurnPlansView | null,
): CorrectionFieldOptionsFn {
  return (descriptor, baseValues) => {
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
}

// The shared correction field renderer. Both the Records details/summary form
// and the always-open drawer form render their inputs through this component so
// field markup, test ids and change handling stay identical.
export function CorrectionFieldInputs({
  kind,
  testId,
  baseValues,
  values,
  showPlans,
  fieldsDisabled,
  fieldOptions,
  onChange,
}: {
  kind: CorrectionRecordKind;
  testId: string;
  baseValues: Record<string, string>;
  values: Record<string, string>;
  showPlans: boolean;
  fieldsDisabled: boolean;
  fieldOptions: CorrectionFieldOptionsFn;
  onChange: (field: string, value: string) => void;
}) {
  const fields = correctionFields(kind, { showPlans });
  const inputBase = `tavola-correct-${testId}-`;
  return (
    <>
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
    </>
  );
}

// The shared correction form footer: save error, status message, locked note
// and the Save correction button. Rendered inside the form element by both
// presentation variants.
export function CorrectionFormFooter({
  testId,
  formState,
  locked,
}: {
  testId: string;
  formState: CorrectionFormState;
  locked: boolean;
}) {
  return (
    <>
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
    </>
  );
}

// The shared stale-draft notice shown after a head conflict. Both presentation
// variants render this instead of the form while a stale draft is held.
export function CorrectionStaleNotice({
  kind,
  testId,
  stale,
  showPlans,
  locked,
  onReopen,
}: {
  kind: CorrectionRecordKind;
  testId: string;
  stale: CorrectionDraft;
  showPlans: boolean;
  locked: boolean;
  onReopen: () => void;
}) {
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
