import { useCallback, useEffect, useRef, useState } from "react";
import { getPlans, startCorrection, toMappedError, type TurnPlansView } from "../api.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  applyCorrectionFieldChange,
  buildCorrectionEdit,
  clientError,
  clipText,
  correctionDraftKey,
  correctionDraftsStorageKey,
  correctionRecordKey,
  correctionSaveBlockReason,
  generateRequestId,
  getCorrectionDraft,
  keepsPendingCorrectionRequest,
  nextCorrectionRequestId,
  parseCorrectionDrafts,
  plansForHead,
  serializeCorrectionDrafts,
  withoutPlanFields,
  type CorrectionDraft,
  type CorrectionRecordKind,
  type MappedError,
  type PendingCorrectionSave,
} from "../pure.ts";
import { EMPTY_CORRECTION_FORM_STATE, type CorrectionFormState } from "./correction-form.tsx";

export interface CorrectionOrchestrationOptions {
  campaignId: string;
  headTurnId: string;
  headRequestId: string | null;
  gmNotesOn: boolean;
  locked: boolean;
  onCorrectionCommitted: (nextHeadTurnId: string) => Promise<void>;
  onRefreshHead: () => Promise<unknown>;
  onAnnounce: (message: string) => void;
}

export interface CorrectionOrchestration {
  plans: TurnPlansView | null;
  plansLoading: boolean;
  plansError: MappedError | null;
  loadPlans: () => Promise<void>;
  currentPlans: TurnPlansView | null;
  showPlans: boolean;
  drafts: Record<string, CorrectionDraft>;
  getDraft: (kind: CorrectionRecordKind, id: string) => CorrectionDraft | null;
  getFormState: (recordKey: string) => CorrectionFormState;
  getStaleDraft: (recordKey: string) => CorrectionDraft | null;
  isFormOpen: (recordKey: string) => boolean;
  updateDraft: (
    kind: CorrectionRecordKind,
    id: string,
    baseValues: Record<string, string>,
    field: string,
    value: string,
  ) => void;
  saveCorrection: (
    kind: CorrectionRecordKind,
    id: string,
    baseValues: Record<string, string>,
  ) => Promise<void>;
  reopenCorrection: (recordKey: string) => void;
  setFormOpen: (recordKey: string, open: boolean) => void;
}

// Shared draft/save/conflict orchestration for every correction form. The
// Records subview (CampaignView) runs many concurrent forms keyed by record;
// the point-of-use drawer (CorrectionDrawerBody) runs one. Both share session
// draft storage, same-request replay, and head-conflict semantics through
// this one hook, so a behavioral fix lands in one place.
export function useCorrectionOrchestration({
  campaignId,
  headTurnId,
  headRequestId,
  gmNotesOn,
  locked,
  onCorrectionCommitted,
  onRefreshHead,
  onAnnounce,
}: CorrectionOrchestrationOptions): CorrectionOrchestration {
  const [plans, setPlans] = useState<TurnPlansView | null>(null);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<MappedError | null>(null);
  const plansRequestRef = useRef(0);
  const currentHeadIdRef = useRef(headTurnId);

  const [drafts, setDrafts] = useState<Record<string, CorrectionDraft>>(() =>
    parseCorrectionDrafts(readSessionValue(correctionDraftsStorageKey(campaignId))),
  );
  const [staleDrafts, setStaleDrafts] = useState<Record<string, CorrectionDraft>>({});
  const [pendingSaves, setPendingSaves] = useState<Record<string, PendingCorrectionSave>>({});
  const [formStates, setFormStates] = useState<Record<string, CorrectionFormState>>({});
  const [openForms, setOpenForms] = useState<Record<string, boolean>>({});

  // Session draft sharing: every correction form in this campaign reads and
  // writes the same storage key, so a draft started in Records appears in the
  // drawer and vice versa.
  useEffect(() => {
    writeSessionValue(
      correctionDraftsStorageKey(campaignId),
      Object.keys(drafts).length > 0 ? serializeCorrectionDrafts(drafts) : null,
    );
  }, [drafts, campaignId]);

  const loadPlans = useCallback(async () => {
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
  }, [campaignId]);

  // Head changes reset per-form state, filter session drafts to the new head,
  // and strip plan fields from stale drafts so they never stay on screen.
  useEffect(() => {
    const headChanged = currentHeadIdRef.current !== headTurnId;
    currentHeadIdRef.current = headTurnId;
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
          if (draft.headTurnId !== headTurnId) continue;
          next[correctionDraftKey(draft.headTurnId, draft.kind, draft.id)] = draft;
        }
        return next;
      });
    }
    setStaleDrafts((previous) => {
      const next: Record<string, CorrectionDraft> = {};
      for (const [key, draft] of Object.entries(previous)) {
        next[key] = withoutPlanFields(draft);
      }
      return next;
    });
    if (gmNotesOn) void loadPlans();
  }, [headTurnId, gmNotesOn, loadPlans]);

  const currentPlans = gmNotesOn ? plansForHead(plans, headTurnId) : null;
  const showPlans = currentPlans !== null;

  const getDraft = useCallback(
    (kind: CorrectionRecordKind, id: string): CorrectionDraft | null =>
      getCorrectionDraft(drafts, headTurnId, kind, id),
    [drafts, headTurnId],
  );

  const getFormState = useCallback(
    (recordKey: string): CorrectionFormState => formStates[recordKey] ?? EMPTY_CORRECTION_FORM_STATE,
    [formStates],
  );

  const getStaleDraft = useCallback(
    (recordKey: string): CorrectionDraft | null => staleDrafts[recordKey] ?? null,
    [staleDrafts],
  );

  const isFormOpen = useCallback((recordKey: string): boolean => openForms[recordKey] === true, [openForms]);

  const setFormOpen = useCallback((recordKey: string, open: boolean) => {
    setOpenForms((previous) => ({ ...previous, [recordKey]: open }));
  }, []);

  const setFormState = useCallback((recordKey: string, state: CorrectionFormState) => {
    setFormStates((previous) => ({ ...previous, [recordKey]: state }));
  }, []);

  const updateDraft = useCallback(
    (
      kind: CorrectionRecordKind,
      id: string,
      baseValues: Record<string, string>,
      field: string,
      value: string,
    ) => {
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
    },
    [headTurnId, headRequestId],
  );

  const saveCorrection = useCallback(
    async (kind: CorrectionRecordKind, id: string, baseValues: Record<string, string>) => {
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
      const draft = getCorrectionDraft(drafts, headTurnId, kind, id);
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
          delete next[correctionDraftKey(headTurnId, kind, id)];
          return next;
        });
        setStaleDrafts((previous) => {
          const next = { ...previous };
          delete next[recordKey];
          return next;
        });
        setFormState(recordKey, { busy: false, error: null, message: "Correction saved." });
        onAnnounce("Correction saved.");
        await onCorrectionCommitted(result.turnId);
      } catch (error: unknown) {
        const mapped = toMappedError(error);
        // An unknown result or a network failure keeps the request id, so the
        // next Save replays the same request instead of applying the
        // correction again.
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
    },
    [
      campaignId,
      headTurnId,
      headRequestId,
      locked,
      drafts,
      pendingSaves,
      showPlans,
      onCorrectionCommitted,
      onRefreshHead,
      onAnnounce,
      setFormState,
    ],
  );

  const reopenCorrection = useCallback((recordKey: string) => {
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
  }, []);

  return {
    plans,
    plansLoading,
    plansError,
    loadPlans,
    currentPlans,
    showPlans,
    drafts,
    getDraft,
    getFormState,
    getStaleDraft,
    isFormOpen,
    updateDraft,
    saveCorrection,
    reopenCorrection,
    setFormOpen,
  };
}
