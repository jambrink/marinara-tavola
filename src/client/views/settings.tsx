import { useEffect, useState } from "react";
import {
  patchCampaign,
  toMappedError,
  type Campaign,
  type CampaignDetailResponse,
  type CampaignWriteResponse,
} from "../api.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import {
  CAMPAIGN_FIELD_LAYOUT,
  PLANNING_MODEL_HELP,
  PLANNING_MODEL_LABEL,
  RECORDS_MODEL_HELP,
  RECORDS_MODEL_LABEL,
  SPEAKER_MODEL_HELP,
  SPEAKER_MODEL_LABEL,
  STORE_RAW_MODEL_OUTPUT_HELP,
  STORE_RAW_MODEL_OUTPUT_LABEL,
  buildSettingsConnectionPatch,
  buildSettingsFieldPatch,
  buildSettingsPlanConnectionPatch,
  buildSettingsRecordsConnectionPatch,
  buildSettingsSpeakerConnectionPatch,
  buildSettingsStoreRawOutputPatch,
  buildSettingsTraitsPatch,
  campaignFieldsOverLimit,
  campaignToDraft,
  clipText,
  clientError,
  parseSettingsTraitsInput,
  recordsModelDisplayLabel,
  settingsDisplayValues,
  settingsTraitsFormEdit,
  settingsTraitsFormFromStored,
  settingsTraitsFormSync,
  settingsHasConnectionChange,
  settingsHasFieldChanges,
  settingsHasPlanConnectionChange,
  settingsHasRecordsConnectionChange,
  settingsHasSpeakerConnectionChange,
  settingsHasStoreRawOutputChange,
  connectionValueLabel,
  speakerConnectionDisplayLabel,
  type CampaignTextField,
  type MappedError,
  type PendingSettings,
  type SettingsFieldPatch,
} from "../pure.ts";
import {
  CampaignFieldInput,
  ConnectionModelLines,
  ErrorBox,
  ExportBackupSection,
  useConnectionModel,
} from "./shared.tsx";
import { ArtFoundationSettingsCard } from "../art/art-foundation.tsx";
import { AutoPaintSettingsCard } from "../art/auto-settings.tsx";
import type { AutoPaintRootValue } from "../art/auto-root.ts";

function conflictMessage(
  part: "fields" | "connection" | "planning" | "records" | "speaker",
  revision: number | null,
  reloaded: boolean,
): string {
  const kept =
    part === "fields"
      ? "Your field edits are kept and were not saved."
      : part === "connection"
        ? "Your connection selection is kept and was not saved."
        : part === "planning"
          ? "Your planning connection selection is kept and was not saved."
          : part === "records"
            ? "Your records connection selection is kept and was not saved."
            : "Your speaker labels connection selection is kept and was not saved.";
  const revisionText = revision !== null ? ` The current revision is ${revision}.` : "";
  if (!reloaded) {
    return `${kept} The latest campaign could not be reloaded.${revisionText}`;
  }
  const saveLabel =
    part === "fields"
      ? "Save fields"
      : part === "connection"
        ? "Save connection"
        : part === "planning"
          ? "Save planning connection"
          : part === "records"
            ? "Save records connection"
            : "Save speaker connection";
  return `${kept} The latest saved campaign is loaded.${revisionText} Select ${saveLabel} to try again.`;
}

export function SettingsView({
  campaign,
  revision,
  pending,
  savingFields,
  savingConnection,
  savingPlanning,
  savingRecords,
  savingSpeaker,
  savingStoreRawOutput,
  onSavingFieldsChange,
  onSavingConnectionChange,
  onSavingPlanningChange,
  onSavingRecordsChange,
  onSavingSpeakerChange,
  onSavingStoreRawOutputChange,
  onFieldChange,
  onConnectionChange,
  onPlanConnectionChange,
  onRecordsConnectionChange,
  onSpeakerConnectionChange,
  onStoreRawOutputChange,
  onFieldEditsSaved,
  onConnectionSaved,
  onPlanConnectionSaved,
  onRecordsConnectionSaved,
  onSpeakerConnectionSaved,
  onStoreRawOutputSaved,
  onDiscardFieldEdits,
  onDiscardConnection,
  onDiscardPlanConnection,
  onDiscardRecordsConnection,
  onDiscardSpeakerConnection,
  onDiscardStoreRawOutput,
  capabilityProps,
  introducedNpcs = [],
  onCampaignUpdated,
  onRefreshCampaign,
  onAnnounce,
  autoPaint,
}: {
  campaign: Campaign;
  revision: number;
  pending: PendingSettings | null;
  savingFields: boolean;
  savingConnection: boolean;
  savingPlanning: boolean;
  savingRecords: boolean;
  savingSpeaker: boolean;
  savingStoreRawOutput: boolean;
  onSavingFieldsChange: (saving: boolean) => void;
  onSavingConnectionChange: (saving: boolean) => void;
  onSavingPlanningChange: (saving: boolean) => void;
  onSavingRecordsChange: (saving: boolean) => void;
  onSavingSpeakerChange: (saving: boolean) => void;
  onSavingStoreRawOutputChange: (saving: boolean) => void;
  onFieldChange: (field: CampaignTextField, value: string) => void;
  onConnectionChange: (connectionId: string | null) => void;
  onPlanConnectionChange: (connectionId: string | null) => void;
  onRecordsConnectionChange: (connectionId: string | null) => void;
  onSpeakerConnectionChange: (connectionId: string | null) => void;
  onStoreRawOutputChange: (value: boolean) => void;
  onFieldEditsSaved: (patch: SettingsFieldPatch) => void;
  onConnectionSaved: (connectionId: string | null) => void;
  onPlanConnectionSaved: (connectionId: string | null) => void;
  onRecordsConnectionSaved: (connectionId: string | null) => void;
  onSpeakerConnectionSaved: (connectionId: string | null) => void;
  onStoreRawOutputSaved: (value: boolean) => void;
  onDiscardFieldEdits: () => void;
  onDiscardConnection: () => void;
  onDiscardPlanConnection: () => void;
  onDiscardRecordsConnection: () => void;
  onDiscardSpeakerConnection: () => void;
  onDiscardStoreRawOutput: () => void;
  capabilityProps: TavolaCapabilityProps;
  introducedNpcs?: readonly { id: string; label: string }[];
  onCampaignUpdated: (response: CampaignWriteResponse) => void;
  onRefreshCampaign: () => Promise<CampaignDetailResponse | null>;
  onAnnounce: (message: string) => void;
  /** The campaign-scoped automatic-painting root (item 2, checkpoint C3b). */
  autoPaint: AutoPaintRootValue;
}) {
  const [picking, setPicking] = useState(false);
  const [pickingPlanning, setPickingPlanning] = useState(false);
  const [pickingRecords, setPickingRecords] = useState(false);
  const [pickingSpeaker, setPickingSpeaker] = useState(false);
  const [fieldsError, setFieldsError] = useState<MappedError | null>(null);
  const [saveError, setSaveError] = useState<MappedError | null>(null);
  const [pickerError, setPickerError] = useState<MappedError | null>(null);
  const [planningSaveError, setPlanningSaveError] = useState<MappedError | null>(null);
  const [planningPickerError, setPlanningPickerError] = useState<MappedError | null>(null);
  const [recordsSaveError, setRecordsSaveError] = useState<MappedError | null>(null);
  const [recordsPickerError, setRecordsPickerError] = useState<MappedError | null>(null);
  const [speakerSaveError, setSpeakerSaveError] = useState<MappedError | null>(null);
  const [speakerPickerError, setSpeakerPickerError] = useState<MappedError | null>(null);
  const [fieldsNotice, setFieldsNotice] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const [planningNotice, setPlanningNotice] = useState<string | null>(null);
  const [planningSaveNotice, setPlanningSaveNotice] = useState<string | null>(null);
  const [recordsNotice, setRecordsNotice] = useState<string | null>(null);
  const [recordsSaveNotice, setRecordsSaveNotice] = useState<string | null>(null);
  const [speakerNotice, setSpeakerNotice] = useState<string | null>(null);
  const [speakerSaveNotice, setSpeakerSaveNotice] = useState<string | null>(null);
  const [fieldsConflict, setFieldsConflict] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [planningConflict, setPlanningConflict] = useState<string | null>(null);
  const [recordsConflict, setRecordsConflict] = useState<string | null>(null);
  const [speakerConflict, setSpeakerConflict] = useState<string | null>(null);
  const [rawOutputSaveError, setRawOutputSaveError] = useState<MappedError | null>(null);
  const [rawOutputConflict, setRawOutputConflict] = useState<string | null>(null);
  const [rawOutputNotice, setRawOutputNotice] = useState<string | null>(null);
  const [traitsForm, setTraitsForm] = useState(() => settingsTraitsFormFromStored(campaign.traits ?? null));
  const [savingTraits, setSavingTraits] = useState(false);
  const [traitsError, setTraitsError] = useState<MappedError | null>(null);
  const [traitsConflict, setTraitsConflict] = useState<string | null>(null);
  const [traitsNotice, setTraitsNotice] = useState<string | null>(null);

  useEffect(() => {
    setTraitsForm(settingsTraitsFormFromStored(campaign.traits ?? null));
    setTraitsError(null);
    setTraitsConflict(null);
    setTraitsNotice(null);
  }, [campaign.id]);

  useEffect(() => {
    setTraitsForm((previous) => settingsTraitsFormSync(previous, campaign.traits ?? null));
  }, [campaign.traits]);

  const pickConnection = capabilityProps.ui?.pickConnection;
  const busy =
    savingFields ||
    savingConnection ||
    savingPlanning ||
    savingRecords ||
    savingSpeaker ||
    savingStoreRawOutput ||
    savingTraits;
  const stored = campaignToDraft(campaign);
  const storedPlanningConnectionId = campaign.planConnectionId ?? null;
  const storedRecordsConnectionId = campaign.recordsConnectionId ?? null;
  const storedSpeakerConnectionId = campaign.speakerConnectionId ?? null;
  const display = settingsDisplayValues(campaign, pending);
  const { lookup: connectionLookup } = useConnectionModel(display.narratorConnectionId);
  const { lookup: planningLookup } = useConnectionModel(display.planConnectionId);
  const { lookup: recordsLookup } = useConnectionModel(display.recordsConnectionId);
  const { lookup: speakerLookup } = useConnectionModel(display.speakerConnectionId);
  const hasFieldEdits = settingsHasFieldChanges(campaign, pending);
  const hasConnectionEdit = settingsHasConnectionChange(campaign, pending);
  const hasPlanningEdit = settingsHasPlanConnectionChange(campaign, pending);
  const hasRecordsEdit = settingsHasRecordsConnectionChange(campaign, pending);
  const hasSpeakerEdit = settingsHasSpeakerConnectionChange(campaign, pending);
  const hasRawOutputEdit = settingsHasStoreRawOutputChange(campaign, pending);
  const overLimit = campaignFieldsOverLimit(display.fields).length > 0;
  const issuePaths = new Set(fieldsError?.issues.map((issue) => issue.path) ?? []);

  const updateField = (field: CampaignTextField, value: string) => {
    onFieldChange(field, value);
    setFieldsError(null);
    setFieldsConflict(null);
    setFieldsNotice(null);
  };

  const reloadAfterConflict = async (
    part: "fields" | "connection" | "planning" | "records" | "speaker",
    mapped: MappedError,
  ): Promise<string> => {
    const kept =
      part === "fields"
        ? "Your field edits are kept."
        : part === "connection"
          ? "Your connection selection is kept."
          : part === "planning"
            ? "Your planning connection selection is kept."
            : part === "records"
              ? "Your records connection selection is kept."
              : "Your speaker labels connection selection is kept.";
    const refreshed = await onRefreshCampaign();
    if (refreshed) {
      onAnnounce(`This campaign changed elsewhere. Reloaded the latest campaign. ${kept}`);
      return conflictMessage(part, refreshed.revision, true);
    }
    onAnnounce(`This campaign changed elsewhere. The latest campaign could not be reloaded. ${kept}`);
    return conflictMessage(part, mapped.currentRevision, false);
  };

  const discardFieldEdits = () => {
    if (busy) return;
    onDiscardFieldEdits();
    setFieldsError(null);
    setFieldsConflict(null);
    setFieldsNotice(null);
    onAnnounce("Field edits discarded.");
  };

  const saveFields = async () => {
    if (busy || overLimit) return;
    setFieldsError(null);
    setFieldsConflict(null);
    setFieldsNotice(null);
    const patch = buildSettingsFieldPatch(campaign, pending, revision);
    if (!patch) {
      setFieldsNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingFieldsChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onFieldEditsSaved(patch);
      setFieldsNotice("Campaign fields saved.");
      onAnnounce("Campaign fields saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setFieldsConflict(await reloadAfterConflict("fields", mapped));
        return;
      }
      setFieldsError(mapped);
      onAnnounce(`Campaign fields were not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingFieldsChange(false);
    }
  };

  const chooseConnection = async () => {
    if (typeof pickConnection !== "function" || picking || busy) return;
    setPicking(true);
    setSaveError(null);
    setPickerError(null);
    setSaveNotice(null);
    setConnectionNotice(null);
    setConflictNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: display.narratorConnectionId,
        title: "Choose Narrator connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        if (value === stored.narratorConnectionId) {
          onDiscardConnection();
          setConnectionNotice("Narrator connection is unchanged.");
          onAnnounce("Narrator connection is unchanged.");
          return;
        }
        onConnectionChange(value);
        setConnectionNotice(
          value
            ? "Narrator connection selected. Select Save connection to keep it."
            : "No Narrator connection selected. Select Save connection to clear it.",
        );
        onAnnounce(value ? "Narrator connection selected." : "No Narrator connection selected.");
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setPickerError(mapped);
      onAnnounce(mapped.message);
    } finally {
      setPicking(false);
    }
  };

  const discardConnection = () => {
    if (busy) return;
    onDiscardConnection();
    setSaveError(null);
    setPickerError(null);
    setSaveNotice(null);
    setConnectionNotice(null);
    setConflictNotice(null);
    onAnnounce("Connection selection discarded.");
  };

  const saveConnection = async () => {
    if (busy) return;
    setSaveError(null);
    setPickerError(null);
    setSaveNotice(null);
    setConnectionNotice(null);
    setConflictNotice(null);
    const patch = buildSettingsConnectionPatch(campaign, pending, revision);
    if (!patch) {
      setConnectionNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingConnectionChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onConnectionSaved(patch.narratorConnectionId);
      setSaveNotice("Narrator connection saved.");
      onAnnounce("Narrator connection saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setConflictNotice(await reloadAfterConflict("connection", mapped));
        return;
      }
      setSaveError(mapped);
      onAnnounce(`Narrator connection was not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingConnectionChange(false);
    }
  };

  const choosePlanningConnection = async () => {
    if (typeof pickConnection !== "function" || pickingPlanning || busy) return;
    setPickingPlanning(true);
    setPlanningSaveError(null);
    setPlanningPickerError(null);
    setPlanningSaveNotice(null);
    setPlanningNotice(null);
    setPlanningConflict(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: display.planConnectionId,
        title: "Choose Planning model (optional)",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        if (value === storedPlanningConnectionId) {
          onDiscardPlanConnection();
          setPlanningNotice("Planning connection is unchanged.");
          onAnnounce("Planning connection is unchanged.");
          return;
        }
        onPlanConnectionChange(value);
        setPlanningNotice(
          value
            ? "Planning connection selected. Select Save planning connection to keep it."
            : "Same as Narrator selected. Select Save planning connection to keep it.",
        );
        onAnnounce(value ? "Planning connection selected." : "Same as Narrator selected.");
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setPlanningPickerError(mapped);
      onAnnounce(mapped.message);
    } finally {
      setPickingPlanning(false);
    }
  };

  const discardPlanningConnection = () => {
    if (busy) return;
    onDiscardPlanConnection();
    setPlanningSaveError(null);
    setPlanningPickerError(null);
    setPlanningSaveNotice(null);
    setPlanningNotice(null);
    setPlanningConflict(null);
    onAnnounce("Planning connection selection discarded.");
  };

  const useSameAsNarratorForPlanning = () => {
    if (busy) return;
    setPlanningSaveError(null);
    setPlanningPickerError(null);
    setPlanningSaveNotice(null);
    setPlanningConflict(null);
    onPlanConnectionChange(null);
    setPlanningNotice("Same as Narrator selected. Select Save planning connection to keep it.");
    onAnnounce("Same as Narrator selected.");
  };

  const savePlanningConnection = async () => {
    if (busy) return;
    setPlanningSaveError(null);
    setPlanningPickerError(null);
    setPlanningSaveNotice(null);
    setPlanningNotice(null);
    setPlanningConflict(null);
    const patch = buildSettingsPlanConnectionPatch(campaign, pending, revision);
    if (!patch) {
      setPlanningNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingPlanningChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onPlanConnectionSaved(patch.planConnectionId);
      setPlanningSaveNotice("Planning connection saved.");
      onAnnounce("Planning connection saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setPlanningConflict(await reloadAfterConflict("planning", mapped));
        return;
      }
      setPlanningSaveError(mapped);
      onAnnounce(`Planning connection was not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingPlanningChange(false);
    }
  };

  const chooseRecordsConnection = async () => {
    if (typeof pickConnection !== "function" || pickingRecords || busy) return;
    setPickingRecords(true);
    setRecordsSaveError(null);
    setRecordsPickerError(null);
    setRecordsSaveNotice(null);
    setRecordsNotice(null);
    setRecordsConflict(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: display.recordsConnectionId,
        title: "Choose Records model (optional)",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        if (value === storedRecordsConnectionId) {
          onDiscardRecordsConnection();
          setRecordsNotice("Records connection is unchanged.");
          onAnnounce("Records connection is unchanged.");
          return;
        }
        onRecordsConnectionChange(value);
        setRecordsNotice(
          value
            ? "Records connection selected. Select Save records connection to keep it."
            : "Same as Narrator selected. Select Save records connection to keep it.",
        );
        onAnnounce(value ? "Records connection selected." : "Same as Narrator selected.");
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setRecordsPickerError(mapped);
      onAnnounce(mapped.message);
    } finally {
      setPickingRecords(false);
    }
  };

  const discardRecordsConnection = () => {
    if (busy) return;
    onDiscardRecordsConnection();
    setRecordsSaveError(null);
    setRecordsPickerError(null);
    setRecordsSaveNotice(null);
    setRecordsNotice(null);
    setRecordsConflict(null);
    onAnnounce("Records connection selection discarded.");
  };

  const useSameAsNarratorForRecords = () => {
    if (busy) return;
    setRecordsSaveError(null);
    setRecordsPickerError(null);
    setRecordsSaveNotice(null);
    setRecordsConflict(null);
    onRecordsConnectionChange(null);
    setRecordsNotice("Same as Narrator selected. Select Save records connection to keep it.");
    onAnnounce("Same as Narrator selected.");
  };

  const saveRecordsConnection = async () => {
    if (busy) return;
    setRecordsSaveError(null);
    setRecordsPickerError(null);
    setRecordsSaveNotice(null);
    setRecordsNotice(null);
    setRecordsConflict(null);
    const patch = buildSettingsRecordsConnectionPatch(campaign, pending, revision);
    if (!patch) {
      setRecordsNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingRecordsChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onRecordsConnectionSaved(patch.recordsConnectionId);
      setRecordsSaveNotice("Records connection saved.");
      onAnnounce("Records connection saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setRecordsConflict(await reloadAfterConflict("records", mapped));
        return;
      }
      setRecordsSaveError(mapped);
      onAnnounce(`Records connection was not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingRecordsChange(false);
    }
  };

  const chooseSpeakerConnection = async () => {
    if (typeof pickConnection !== "function" || pickingSpeaker || busy) return;
    setPickingSpeaker(true);
    setSpeakerSaveError(null);
    setSpeakerPickerError(null);
    setSpeakerSaveNotice(null);
    setSpeakerNotice(null);
    setSpeakerConflict(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: display.speakerConnectionId,
        title: "Choose Speaker labels connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        if (value === storedSpeakerConnectionId) {
          onDiscardSpeakerConnection();
          setSpeakerNotice("Speaker labels connection is unchanged.");
          onAnnounce("Speaker labels connection is unchanged.");
          return;
        }
        onSpeakerConnectionChange(value);
        setSpeakerNotice(
          value
            ? "Speaker labels connection selected. Select Save speaker connection to keep it."
            : "Speaker labels Off selected. Select Save speaker connection to keep it.",
        );
        onAnnounce(value ? "Speaker labels connection selected." : "Speaker labels Off selected.");
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setSpeakerPickerError(mapped);
      onAnnounce(mapped.message);
    } finally {
      setPickingSpeaker(false);
    }
  };

  const discardSpeakerConnection = () => {
    if (busy) return;
    onDiscardSpeakerConnection();
    setSpeakerSaveError(null);
    setSpeakerPickerError(null);
    setSpeakerSaveNotice(null);
    setSpeakerNotice(null);
    setSpeakerConflict(null);
    onAnnounce("Speaker labels connection selection discarded.");
  };

  // Stages Off (null). Off never means Same as Narrator. The separate Save
  // command keeps it, matching the other connection rows.
  const turnOffSpeakerLabels = () => {
    if (busy) return;
    setSpeakerSaveError(null);
    setSpeakerPickerError(null);
    setSpeakerSaveNotice(null);
    setSpeakerConflict(null);
    onSpeakerConnectionChange(null);
    setSpeakerNotice("Speaker labels Off selected. Select Save speaker connection to keep it.");
    onAnnounce("Speaker labels Off selected.");
  };

  const saveSpeakerConnection = async () => {
    if (busy) return;
    setSpeakerSaveError(null);
    setSpeakerPickerError(null);
    setSpeakerSaveNotice(null);
    setSpeakerNotice(null);
    setSpeakerConflict(null);
    const patch = buildSettingsSpeakerConnectionPatch(campaign, pending, revision);
    if (!patch) {
      setSpeakerNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingSpeakerChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onSpeakerConnectionSaved(patch.speakerConnectionId);
      setSpeakerSaveNotice(
        patch.speakerConnectionId === null
          ? "Speaker labels turned off."
          : "Speaker labels connection saved.",
      );
      onAnnounce(
        patch.speakerConnectionId === null
          ? "Speaker labels turned off."
          : "Speaker labels connection saved.",
      );
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setSpeakerConflict(await reloadAfterConflict("speaker", mapped));
        return;
      }
      setSpeakerSaveError(mapped);
      onAnnounce(`Speaker labels connection was not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingSpeakerChange(false);
    }
  };

  const saveStoreRawOutput = async () => {
    if (busy) return;
    setRawOutputSaveError(null);
    setRawOutputConflict(null);
    setRawOutputNotice(null);
    const patch = buildSettingsStoreRawOutputPatch(campaign, pending, revision);
    if (!patch) {
      setRawOutputNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    onSavingStoreRawOutputChange(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      onStoreRawOutputSaved(patch.storeRawModelOutput);
      setRawOutputNotice("Debug setting saved.");
      onAnnounce("Debug setting saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        const kept = "Your debug setting selection is kept.";
        const refreshed = await onRefreshCampaign();
        if (refreshed) {
          onAnnounce(`This campaign changed elsewhere. Reloaded the latest campaign. ${kept}`);
          setRawOutputConflict(
            `${kept} The latest saved campaign is loaded. Select Save debug setting to try again.`,
          );
        } else {
          onAnnounce(`This campaign changed elsewhere. The latest campaign could not be reloaded. ${kept}`);
          setRawOutputConflict(`${kept} The latest campaign could not be reloaded.`);
        }
        return;
      }
      setRawOutputSaveError(mapped);
      onAnnounce(`Debug setting was not saved. ${clipText(mapped.message)}`);
    } finally {
      onSavingStoreRawOutputChange(false);
    }
  };

  const discardStoreRawOutput = () => {
    if (busy) return;
    onDiscardStoreRawOutput();
    setRawOutputSaveError(null);
    setRawOutputConflict(null);
    setRawOutputNotice(null);
    onAnnounce("Debug setting discarded.");
  };

  const discardTraits = () => {
    if (busy) return;
    setTraitsForm(settingsTraitsFormFromStored(campaign.traits ?? null));
    setTraitsError(null);
    setTraitsConflict(null);
    setTraitsNotice(null);
    onAnnounce("Trait edits discarded.");
  };

  const saveTraits = async () => {
    if (busy) return;
    setTraitsError(null);
    setTraitsConflict(null);
    setTraitsNotice(null);
    const patch = buildSettingsTraitsPatch(campaign, traitsForm.strengths, traitsForm.weakness, revision);
    if (!patch) {
      setTraitsNotice("No changes to save.");
      onAnnounce("No changes to save.");
      return;
    }
    setSavingTraits(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      setTraitsForm(
        settingsTraitsFormFromStored(parseSettingsTraitsInput(traitsForm.strengths, traitsForm.weakness)),
      );
      setTraitsNotice("Character traits saved.");
      onAnnounce("Character traits saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        const refreshed = await onRefreshCampaign();
        if (refreshed) {
          onAnnounce(
            "This campaign changed elsewhere. Reloaded the latest campaign. Your trait edits are kept and were not saved.",
          );
          setTraitsConflict(
            "Your trait edits are kept and were not saved. The latest saved campaign is loaded. Select Save traits to try again.",
          );
        } else {
          onAnnounce(
            "This campaign changed elsewhere. The latest campaign could not be reloaded. Your trait edits are kept and were not saved.",
          );
          setTraitsConflict(
            "Your trait edits are kept and were not saved. The latest campaign could not be reloaded.",
          );
        }
        return;
      }
      setTraitsError(mapped);
      onAnnounce(`Character traits were not saved. ${clipText(mapped.message)}`);
    } finally {
      setSavingTraits(false);
    }
  };

  return (
    <section
      className="tavola-section"
      aria-labelledby="tavola-settings-heading"
      data-testid="settings-screen"
    >
      <h3 id="tavola-settings-heading">Settings</h3>

      <section className="tavola-card" aria-labelledby="tavola-settings-fields-heading">
        <h4 id="tavola-settings-fields-heading">Campaign fields</h4>
        <p>Edit the campaign text. Save fields sends only the fields that changed.</p>
        {fieldsConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-fields-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{fieldsConflict}</p>
          </div>
        ) : null}
        <form
          className="tavola-form"
          noValidate
          aria-busy={savingFields || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void saveFields();
          }}
        >
          {fieldsError ? (
            <ErrorBox
              title="Could not save the campaign fields"
              error={fieldsError}
              testId="settings-fields-error"
              reason={fieldsError.code ?? fieldsError.kind}
            />
          ) : null}
          {CAMPAIGN_FIELD_LAYOUT.map(({ field }) => {
            const storedValue = stored.fields[field];
            const localValue = display.fields[field];
            return (
              <CampaignFieldInput
                key={field}
                field={field}
                inputId={`tavola-settings-${field}`}
                testId={`settings-field-${field}`}
                value={localValue}
                onChange={(value) => updateField(field, value)}
                readOnly={false}
                invalid={issuePaths.has(field) || undefined}
                hint={
                  localValue !== storedValue ? (
                    <p className="tavola-muted" data-testid={`settings-current-${field}`}>
                      Current saved value: {storedValue === "" ? "(empty)" : storedValue}
                    </p>
                  ) : null
                }
              />
            );
          })}
          <div className="tavola-actions">
            <button
              type="submit"
              className="tavola-primary"
              data-testid="settings-save-fields"
              disabled={busy || overLimit}
            >
              {savingFields ? "Saving..." : "Save fields"}
            </button>
            {hasFieldEdits ? (
              <button
                type="button"
                data-testid="settings-discard-fields"
                onClick={discardFieldEdits}
                disabled={busy}
              >
                Discard field edits
              </button>
            ) : null}
          </div>
          {fieldsNotice ? (
            <p className="tavola-muted" data-testid="settings-fields-notice">
              {fieldsNotice}
            </p>
          ) : null}
        </form>
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-traits-heading">
        <h4 id="tavola-settings-traits-heading">Character traits</h4>
        <p>
          Strengths and weakness shift a check tier by one step. Separate strengths with commas. Each label
          uses letters, spaces, hyphens, or apostrophes.
        </p>
        {traitsConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-traits-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{traitsConflict}</p>
          </div>
        ) : null}
        {traitsError ? (
          <ErrorBox
            title="Could not save the character traits"
            error={traitsError}
            testId="settings-traits-error"
            reason={traitsError.code ?? traitsError.kind}
          />
        ) : null}
        <div className="tavola-field">
          <label htmlFor="tavola-settings-traits-strengths">Strengths</label>
          <input
            id="tavola-settings-traits-strengths"
            data-testid="settings-traits-strengths"
            type="text"
            value={traitsForm.strengths}
            placeholder="charm, stealth, trickery"
            onChange={(event) => {
              setTraitsForm((previous) => settingsTraitsFormEdit(previous, "strengths", event.target.value));
              setTraitsError(null);
              setTraitsConflict(null);
              setTraitsNotice(null);
            }}
          />
        </div>
        <div className="tavola-field">
          <label htmlFor="tavola-settings-traits-weakness">Weakness</label>
          <input
            id="tavola-settings-traits-weakness"
            data-testid="settings-traits-weakness"
            type="text"
            value={traitsForm.weakness}
            placeholder="brawling"
            onChange={(event) => {
              setTraitsForm((previous) => settingsTraitsFormEdit(previous, "weakness", event.target.value));
              setTraitsError(null);
              setTraitsConflict(null);
              setTraitsNotice(null);
            }}
          />
        </div>
        <div className="tavola-actions">
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-traits"
            onClick={() => void saveTraits()}
            disabled={busy}
          >
            {savingTraits ? "Saving..." : "Save traits"}
          </button>
          <button type="button" data-testid="settings-discard-traits" onClick={discardTraits} disabled={busy}>
            Discard trait edits
          </button>
        </div>
        {traitsNotice ? (
          <p className="tavola-muted" data-testid="settings-traits-notice">
            {traitsNotice}
          </p>
        ) : null}
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-connection-heading">
        <h4 id="tavola-settings-connection-heading">Narrator connection</h4>
        <ConnectionModelLines
          connectionId={display.narratorConnectionId}
          lookup={connectionLookup}
          testIdPrefix="settings"
          connectionLabel="Current connection"
          planConnectionId={display.planConnectionId}
          planLookup={planningLookup}
          recordsConnectionId={display.recordsConnectionId}
          recordsLookup={recordsLookup}
        />
        {display.narratorConnectionId !== campaign.narratorConnectionId ? (
          <p className="tavola-muted" data-testid="settings-selected-connection">
            {display.narratorConnectionId ? (
              <>
                Selected connection: {connectionValueLabel(connectionLookup, display.narratorConnectionId)}.
                Select Save connection to keep it.
              </>
            ) : (
              "No Narrator connection selected. Select Save connection to clear it."
            )}
          </p>
        ) : null}
        {typeof pickConnection !== "function" ? (
          <p className="tavola-notice">
            Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine
            to choose a Narrator connection.
          </p>
        ) : null}
        <div className="tavola-actions">
          {typeof pickConnection === "function" ? (
            <button
              type="button"
              data-testid="settings-connection-picker"
              onClick={() => void chooseConnection()}
              disabled={picking || busy}
            >
              {picking ? "Choosing..." : "Choose connection"}
            </button>
          ) : null}
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-connection"
            onClick={() => void saveConnection()}
            disabled={busy}
          >
            {savingConnection ? "Saving..." : "Save connection"}
          </button>
          {hasConnectionEdit ? (
            <button
              type="button"
              data-testid="settings-discard-connection"
              onClick={discardConnection}
              disabled={busy}
            >
              Discard selection
            </button>
          ) : null}
        </div>
        {connectionNotice ? (
          <p className="tavola-muted" data-testid="settings-connection-notice">
            {connectionNotice}
          </p>
        ) : null}
        {conflictNotice ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{conflictNotice}</p>
          </div>
        ) : null}
        {pickerError ? (
          <ErrorBox
            title="Could not open the connection picker"
            error={pickerError}
            testId="settings-picker-error"
            reason={pickerError.code ?? pickerError.kind}
          />
        ) : null}
        {saveError ? (
          <ErrorBox
            title="Could not save the Narrator connection"
            error={saveError}
            testId="settings-error"
            reason={saveError.code ?? saveError.kind}
          />
        ) : null}
        {saveNotice ? (
          <p className="tavola-muted" data-testid="settings-save-notice">
            {saveNotice}
          </p>
        ) : null}
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-planning-heading">
        <h4 id="tavola-settings-planning-heading">{PLANNING_MODEL_LABEL}</h4>
        <p className="tavola-muted" data-testid="settings-planning-help">
          {PLANNING_MODEL_HELP}
        </p>
        <p>
          <span className="tavola-label">Planning model: </span>
          <span data-testid="settings-planning-current-model">
            {recordsModelDisplayLabel(planningLookup, display.planConnectionId, "planning")}
          </span>
        </p>
        {display.planConnectionId !== storedPlanningConnectionId ? (
          <p className="tavola-muted" data-testid="settings-planning-selected">
            {display.planConnectionId
              ? `Selected connection: ${recordsModelDisplayLabel(planningLookup, display.planConnectionId, "planning")}. Select Save planning connection to keep it.`
              : "Same as Narrator selected. Select Save planning connection to keep it."}
          </p>
        ) : null}
        {typeof pickConnection !== "function" ? (
          <p className="tavola-notice">
            Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine
            to choose a Planning model.
          </p>
        ) : null}
        <div className="tavola-actions">
          {typeof pickConnection === "function" ? (
            <button
              type="button"
              data-testid="settings-planning-picker"
              onClick={() => void choosePlanningConnection()}
              disabled={pickingPlanning || busy}
            >
              {pickingPlanning ? "Choosing..." : "Choose connection"}
            </button>
          ) : null}
          {display.planConnectionId !== null ? (
            <button
              type="button"
              data-testid="settings-planning-clear"
              onClick={useSameAsNarratorForPlanning}
              disabled={busy}
            >
              Use Same as Narrator
            </button>
          ) : null}
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-planning"
            onClick={() => void savePlanningConnection()}
            disabled={busy}
          >
            {savingPlanning ? "Saving..." : "Save planning connection"}
          </button>
          {hasPlanningEdit ? (
            <button
              type="button"
              data-testid="settings-discard-planning"
              onClick={discardPlanningConnection}
              disabled={busy}
            >
              Discard selection
            </button>
          ) : null}
        </div>
        {planningNotice ? (
          <p className="tavola-muted" data-testid="settings-planning-notice">
            {planningNotice}
          </p>
        ) : null}
        {planningConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-planning-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{planningConflict}</p>
          </div>
        ) : null}
        {planningPickerError ? (
          <ErrorBox
            title="Could not open the connection picker"
            error={planningPickerError}
            testId="settings-planning-picker-error"
            reason={planningPickerError.code ?? planningPickerError.kind}
          />
        ) : null}
        {planningSaveError ? (
          <ErrorBox
            title="Could not save the Planning connection"
            error={planningSaveError}
            testId="settings-planning-error"
            reason={planningSaveError.code ?? planningSaveError.kind}
          />
        ) : null}
        {planningSaveNotice ? (
          <p className="tavola-muted" data-testid="settings-planning-save-notice">
            {planningSaveNotice}
          </p>
        ) : null}
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-records-heading">
        <h4 id="tavola-settings-records-heading">{RECORDS_MODEL_LABEL}</h4>
        <p className="tavola-muted" data-testid="settings-records-help">
          {RECORDS_MODEL_HELP}
        </p>
        <p>
          <span className="tavola-label">Records model: </span>
          <span data-testid="settings-records-current-model">
            {recordsModelDisplayLabel(recordsLookup, display.recordsConnectionId)}
          </span>
        </p>
        {display.recordsConnectionId !== storedRecordsConnectionId ? (
          <p className="tavola-muted" data-testid="settings-records-selected">
            {display.recordsConnectionId
              ? `Selected connection: ${recordsModelDisplayLabel(recordsLookup, display.recordsConnectionId)}. Select Save records connection to keep it.`
              : "Same as Narrator selected. Select Save records connection to keep it."}
          </p>
        ) : null}
        {typeof pickConnection !== "function" ? (
          <p className="tavola-notice">
            Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine
            to choose a Records model.
          </p>
        ) : null}
        <div className="tavola-actions">
          {typeof pickConnection === "function" ? (
            <button
              type="button"
              data-testid="settings-records-picker"
              onClick={() => void chooseRecordsConnection()}
              disabled={pickingRecords || busy}
            >
              {pickingRecords ? "Choosing..." : "Choose connection"}
            </button>
          ) : null}
          {display.recordsConnectionId !== null ? (
            <button
              type="button"
              data-testid="settings-records-clear"
              onClick={useSameAsNarratorForRecords}
              disabled={busy}
            >
              Use Same as Narrator
            </button>
          ) : null}
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-records"
            onClick={() => void saveRecordsConnection()}
            disabled={busy}
          >
            {savingRecords ? "Saving..." : "Save records connection"}
          </button>
          {hasRecordsEdit ? (
            <button
              type="button"
              data-testid="settings-discard-records"
              onClick={discardRecordsConnection}
              disabled={busy}
            >
              Discard selection
            </button>
          ) : null}
        </div>
        {recordsNotice ? (
          <p className="tavola-muted" data-testid="settings-records-notice">
            {recordsNotice}
          </p>
        ) : null}
        {recordsConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-records-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{recordsConflict}</p>
          </div>
        ) : null}
        {recordsPickerError ? (
          <ErrorBox
            title="Could not open the connection picker"
            error={recordsPickerError}
            testId="settings-records-picker-error"
            reason={recordsPickerError.code ?? recordsPickerError.kind}
          />
        ) : null}
        {recordsSaveError ? (
          <ErrorBox
            title="Could not save the Records connection"
            error={recordsSaveError}
            testId="settings-records-error"
            reason={recordsSaveError.code ?? recordsSaveError.kind}
          />
        ) : null}
        {recordsSaveNotice ? (
          <p className="tavola-muted" data-testid="settings-records-save-notice">
            {recordsSaveNotice}
          </p>
        ) : null}
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-speaker-heading">
        <h4 id="tavola-settings-speaker-heading">{SPEAKER_MODEL_LABEL}</h4>
        <p className="tavola-muted" data-testid="settings-speaker-help">
          {SPEAKER_MODEL_HELP}
        </p>
        <p>
          <span className="tavola-label">Speaker labels: </span>
          <span data-testid="settings-speaker-current">
            {speakerConnectionDisplayLabel(speakerLookup, display.speakerConnectionId)}
          </span>
        </p>
        {display.speakerConnectionId !== storedSpeakerConnectionId ? (
          <p className="tavola-muted" data-testid="settings-speaker-selected">
            {display.speakerConnectionId
              ? `Selected connection: ${speakerConnectionDisplayLabel(speakerLookup, display.speakerConnectionId)}. Select Save speaker connection to keep it.`
              : "Speaker labels Off selected. Select Save speaker connection to keep it."}
          </p>
        ) : null}
        {typeof pickConnection !== "function" ? (
          <p className="tavola-notice">
            Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine
            to choose a Speaker labels connection.
          </p>
        ) : null}
        <div className="tavola-actions">
          {typeof pickConnection === "function" ? (
            <button
              type="button"
              data-testid="settings-speaker-picker"
              onClick={() => void chooseSpeakerConnection()}
              disabled={pickingSpeaker || busy}
            >
              {pickingSpeaker ? "Choosing..." : "Choose connection"}
            </button>
          ) : null}
          {display.speakerConnectionId !== null ? (
            <button
              type="button"
              data-testid="settings-speaker-off"
              onClick={turnOffSpeakerLabels}
              disabled={busy}
            >
              Turn off
            </button>
          ) : null}
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-speaker"
            onClick={() => void saveSpeakerConnection()}
            disabled={busy}
          >
            {savingSpeaker ? "Saving..." : "Save speaker connection"}
          </button>
          {hasSpeakerEdit ? (
            <button
              type="button"
              data-testid="settings-discard-speaker"
              onClick={discardSpeakerConnection}
              disabled={busy}
            >
              Discard selection
            </button>
          ) : null}
        </div>
        {speakerNotice ? (
          <p className="tavola-muted" data-testid="settings-speaker-notice">
            {speakerNotice}
          </p>
        ) : null}
        {speakerConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-speaker-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{speakerConflict}</p>
          </div>
        ) : null}
        {speakerPickerError ? (
          <ErrorBox
            title="Could not open the connection picker"
            error={speakerPickerError}
            testId="settings-speaker-picker-error"
            reason={speakerPickerError.code ?? speakerPickerError.kind}
          />
        ) : null}
        {speakerSaveError ? (
          <ErrorBox
            title="Could not save the Speaker labels connection"
            error={speakerSaveError}
            testId="settings-speaker-error"
            reason={speakerSaveError.code ?? speakerSaveError.kind}
          />
        ) : null}
        {speakerSaveNotice ? (
          <p className="tavola-muted" data-testid="settings-speaker-save-notice">
            {speakerSaveNotice}
          </p>
        ) : null}
      </section>

      <section className="tavola-card" aria-labelledby="tavola-settings-debug-heading">
        <h4 id="tavola-settings-debug-heading">Debugging</h4>
        <div className="tavola-field">
          <label htmlFor="tavola-settings-store-raw-output">
            <input
              id="tavola-settings-store-raw-output"
              type="checkbox"
              data-testid="settings-store-raw-output"
              checked={display.storeRawModelOutput}
              onChange={(event) => {
                onStoreRawOutputChange(event.target.checked);
                setRawOutputSaveError(null);
                setRawOutputConflict(null);
                setRawOutputNotice(null);
              }}
              disabled={busy}
            />{" "}
            {STORE_RAW_MODEL_OUTPUT_LABEL}
          </label>
          <p className="tavola-muted" data-testid="settings-store-raw-output-help">
            {STORE_RAW_MODEL_OUTPUT_HELP}
          </p>
        </div>
        <div className="tavola-actions">
          <button
            type="button"
            className="tavola-primary"
            data-testid="settings-save-store-raw-output"
            onClick={() => void saveStoreRawOutput()}
            disabled={busy}
          >
            {savingStoreRawOutput ? "Saving..." : "Save debug setting"}
          </button>
          {hasRawOutputEdit ? (
            <button
              type="button"
              data-testid="settings-discard-store-raw-output"
              onClick={discardStoreRawOutput}
              disabled={busy}
            >
              Discard selection
            </button>
          ) : null}
        </div>
        {rawOutputNotice ? (
          <p className="tavola-muted" data-testid="settings-store-raw-output-notice">
            {rawOutputNotice}
          </p>
        ) : null}
        {rawOutputConflict ? (
          <div className="tavola-notice tavola-conflict" data-testid="settings-store-raw-output-conflict">
            <p className="tavola-error-title">This campaign changed elsewhere</p>
            <p>{rawOutputConflict}</p>
          </div>
        ) : null}
        {rawOutputSaveError ? (
          <ErrorBox
            title="Could not save the debug setting"
            error={rawOutputSaveError}
            testId="settings-store-raw-output-error"
            reason={rawOutputSaveError.code ?? rawOutputSaveError.kind}
          />
        ) : null}
      </section>

      <ArtFoundationSettingsCard
        campaign={campaign}
        revision={revision}
        introducedNpcs={introducedNpcs}
        capabilityProps={capabilityProps}
        onCampaignUpdated={onCampaignUpdated}
        onRefreshCampaign={onRefreshCampaign}
        onAnnounce={onAnnounce}
      />

      <AutoPaintSettingsCard
        campaignId={campaign.id}
        imageConnectionId={campaign.imageConnectionId ?? null}
        artAuto={autoPaint.artAuto}
        artAutoStatus={autoPaint.artAutoStatus}
        refreshArtAuto={autoPaint.refreshArtAuto}
        controller={autoPaint.controller}
        portraitMode={autoPaint.portraitMode}
        onArtAutoChange={autoPaint.setArtAutoView}
        onAnnounce={onAnnounce}
      />

      <section className="tavola-card" aria-labelledby="tavola-settings-backup-heading">
        <h4 id="tavola-settings-backup-heading">Backup</h4>
        <p>
          Export the campaign, its turns, progress, checks, and world state as a story-only JSON file or a
          story + art ZIP file.
        </p>
        <ExportBackupSection
          campaignId={campaign.id}
          campaignTitle={campaign.title}
          onAnnounce={onAnnounce}
        />
      </section>
    </section>
  );
}
