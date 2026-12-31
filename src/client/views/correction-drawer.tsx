import { type FormEvent } from "react";
import { type PublicWorldSnapshot } from "../api.ts";
import { correctionRecordKey, correctionRecordTestId, type CorrectionRecordKind } from "../pure.ts";
import {
  CorrectionFieldInputs,
  CorrectionFormFooter,
  CorrectionStaleNotice,
  correctionBaseValuesForTarget,
  createCorrectionFieldOptions,
} from "./correction-form.tsx";
import { useCorrectionOrchestration } from "./use-correction-orchestration.ts";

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

// A single correction form rendered inside a drawer. It shares the session
// draft storage and the save/conflict behavior with the Records correction
// forms through the shared orchestration hook, so a draft started here
// appears there and vice versa. The form is always open; the drawer close
// button dismisses it. Field rendering, base values and option lists come
// from the shared correction-form module.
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
  const recordKey = correctionRecordKey(kind, id);

  const {
    plansLoading,
    currentPlans,
    showPlans,
    getDraft,
    getFormState,
    getStaleDraft,
    updateDraft,
    saveCorrection,
    reopenCorrection,
  } = useCorrectionOrchestration({
    campaignId,
    headTurnId,
    headRequestId,
    gmNotesOn,
    locked,
    onCorrectionCommitted,
    onRefreshHead,
    onAnnounce,
  });

  const baseValues = correctionBaseValuesForTarget(kind, id, snapshot, currentPlans, showPlans);
  const draft = getDraft(kind, id);
  const fieldOptions = createCorrectionFieldOptions(snapshot, currentPlans);
  const formState = getFormState(recordKey);
  const staleDraft = getStaleDraft(recordKey);

  if (!baseValues) {
    return (
      <p className="drawer-meta" data-testid={`correction-missing-${testId}`}>
        This record is not in the current head. Open Records to correct it there.
      </p>
    );
  }

  if (staleDraft) {
    return (
      <CorrectionStaleNotice
        kind={kind}
        testId={testId}
        stale={staleDraft}
        showPlans={showPlans}
        locked={locked}
        onReopen={() => reopenCorrection(recordKey)}
      />
    );
  }

  const values = draft ? draft.values : baseValues;
  const fieldsDisabled = formState.busy || locked;

  return (
    <div className="correction-drawer-form" data-testid={`correction-drawer-${testId}`}>
      {plansLoading ? <p className="drawer-meta">Loading GM notes.</p> : null}
      <form
        className="tavola-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void saveCorrection(kind, id, baseValues);
        }}
      >
        <CorrectionFieldInputs
          kind={kind}
          testId={testId}
          baseValues={baseValues}
          values={values}
          showPlans={showPlans}
          fieldsDisabled={fieldsDisabled}
          fieldOptions={fieldOptions}
          onChange={(field, value) => updateDraft(kind, id, baseValues, field, value)}
        />
        <CorrectionFormFooter testId={testId} formState={formState} locked={locked} />
      </form>
    </div>
  );
}
