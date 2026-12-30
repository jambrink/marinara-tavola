import { useEffect, useRef, useState, type FormEvent } from "react";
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
  correctionRecordTestId,
  correctionSaveBlockReason,
  generateRequestId,
  getCorrectionDraft,
  keepsPendingCorrectionRequest,
  nextCorrectionRequestId,
  parseCorrectionDrafts,
  plansForHead,
  serializeCorrectionDrafts,
  type CorrectionDraft,
  type CorrectionRecordKind,
  type PendingCorrectionSave,
} from "../pure.ts";
import {
  CorrectionFieldInputs,
  CorrectionFormFooter,
  CorrectionStaleNotice,
  EMPTY_CORRECTION_FORM_STATE,
  correctionBaseValuesForTarget,
  createCorrectionFieldOptions,
  type CorrectionFormState,
} from "./correction-form.tsx";

type FormState = CorrectionFormState;

const EMPTY_FORM_STATE: FormState = EMPTY_CORRECTION_FORM_STATE;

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
// forms, so a draft started here appears there and vice versa. The form is
// always open; the drawer close button dismisses it. Field rendering, base
// values and option lists come from the shared correction-form module.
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
  const fieldOptions = createCorrectionFieldOptions(snapshot, currentPlans);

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
    return (
      <CorrectionStaleNotice
        kind={kind}
        testId={testId}
        stale={staleDraft}
        showPlans={showPlans}
        locked={locked}
        onReopen={reopenCorrection}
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
          void saveCorrection();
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
          onChange={updateDraft}
        />
        <CorrectionFormFooter testId={testId} formState={formState} locked={locked} />
      </form>
    </div>
  );
}
