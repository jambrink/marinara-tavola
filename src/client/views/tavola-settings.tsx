import { useEffect, useState } from "react";
import {
  getTavolaSettings,
  putTavolaSettings,
  toMappedError,
  type TavolaSettingsView as TavolaSettingsResponse,
} from "../api.ts";
import type { TavolaSettings } from "../../core/settings.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import {
  PLANNING_MODEL_HELP,
  RECORDS_MODEL_HELP,
  SPEAKER_MODEL_HELP,
  STORE_RAW_MODEL_OUTPUT_HELP,
  STORE_RAW_MODEL_OUTPUT_LABEL,
  TAVOLA_SETTING_ROLES,
  clientError,
  connectionConfirmedUnavailable,
  connectionModelLabel,
  tavaRoleDefault,
  tavaSettingsDirty,
  tavaSettingsEditBegin,
  tavaSettingsEditDiscard,
  tavaSettingsEditSaveConflict,
  tavaSettingsEditSaveFailure,
  tavaSettingsEditSaveStart,
  tavaSettingsEditSaveSuccess,
  tavaSettingsEditSetDebug,
  tavaSettingsEditSetPaintAutomatically,
  tavaSettingsEditSetPortraits,
  tavaSettingsEditSetRole,
  tavaSettingsSaveBody,
  type ConnectionLookup,
  type MappedError,
  type TavolaSettingsEditState,
  type TavolaSettingsRole,
} from "../pure.ts";
import { artAutoRequestCostCopy, artRequestCostCopy } from "../../core/art-generation.ts";
import { ErrorBox, useConnectionModel } from "./shared.tsx";

const ROLE_LABEL: Readonly<Record<TavolaSettingsRole, string>> = Object.freeze({
  narrator: "Narrator",
  planning: "Planning",
  records: "Records",
  speaker: "Speaker labels",
  image: "Image",
});

const ROLE_HELP: Readonly<Record<TavolaSettingsRole, string>> = Object.freeze({
  narrator: "Writes the story you read. New campaigns copy this default at creation.",
  planning: PLANNING_MODEL_HELP,
  records: RECORDS_MODEL_HELP,
  speaker: SPEAKER_MODEL_HELP,
  image:
    "Paints new place and person art. New campaigns copy this default at creation. Choosing an image connection never generates anything on its own.",
});

const ROLE_PICKER_TITLE: Readonly<Record<TavolaSettingsRole, string>> = Object.freeze({
  narrator: "Choose Narrator connection",
  planning: "Choose Planning model (optional)",
  records: "Choose Records model (optional)",
  speaker: "Choose Speaker labels connection",
  image: "Choose image connection",
});

const ROLE_CLEAR_LABEL: Readonly<Record<TavolaSettingsRole, string>> = Object.freeze({
  narrator: "Clear default",
  planning: "Use Same as Narrator",
  records: "Use Same as Narrator",
  speaker: "Turn off",
  image: "Clear default",
});

// The value line for one role row. Null keeps the role's own meaning: Same as
// Narrator for Planning and Records, Off for Speaker labels, and no default
// for Narrator and Image.
function roleValueLabel(role: TavolaSettingsRole, lookup: ConnectionLookup, value: string | null): string {
  if (value === null) {
    if (role === "planning" || role === "records") return "Same as Narrator";
    if (role === "speaker") return "Off";
    return "No default set.";
  }
  return connectionModelLabel(lookup, value) ?? value;
}

function rolePickerKind(role: TavolaSettingsRole): "chat" | "image" {
  return role === "image" ? "image" : "chat";
}

function RoleRow({
  role,
  value,
  disabled,
  picking,
  onPick,
  onClear,
  capabilityProps,
  testIdPrefix,
}: {
  role: TavolaSettingsRole;
  value: string | null;
  disabled: boolean;
  picking: boolean;
  onPick: () => void;
  onClear: () => void;
  capabilityProps: TavolaCapabilityProps;
  testIdPrefix: string;
}) {
  const { lookup, revalidate } = useConnectionModel(value);
  const pickConnection = capabilityProps.ui?.pickConnection;
  const unavailable = value !== null && connectionConfirmedUnavailable(lookup);
  return (
    <div className="tavola-card" data-testid={`${testIdPrefix}-${role}-row`}>
      <h4>{ROLE_LABEL[role]}</h4>
      <p className="tavola-muted" data-testid={`${testIdPrefix}-${role}-help`}>
        {ROLE_HELP[role]}
      </p>
      <p>
        <span className="tavola-label">{ROLE_LABEL[role]} model: </span>
        <span data-testid={`${testIdPrefix}-${role}-value`}>{roleValueLabel(role, lookup, value)}</span>
      </p>
      {unavailable ? (
        <p className="tavola-notice" data-testid={`${testIdPrefix}-${role}-unavailable`}>
          Connection unavailable. Choose another connection.
        </p>
      ) : null}
      {value !== null && lookup.status === "error" ? (
        <div className="tavola-notice" data-testid={`${testIdPrefix}-${role}-lookup-error`}>
          <p>The connection could not be checked. It may still be available.</p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid={`${testIdPrefix}-${role}-revalidate`}
              onClick={revalidate}
              disabled={disabled || picking}
            >
              Revalidate
            </button>
          </div>
        </div>
      ) : null}
      {typeof pickConnection !== "function" ? (
        <p className="tavola-notice">
          Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine to
          choose a {ROLE_LABEL[role]} connection.
        </p>
      ) : (
        <div className="tavola-actions">
          <button
            type="button"
            data-testid={`${testIdPrefix}-${role}-picker`}
            onClick={onPick}
            disabled={disabled || picking}
          >
            {picking ? "Choosing..." : "Choose connection"}
          </button>
          {value !== null ? (
            <button
              type="button"
              data-testid={`${testIdPrefix}-${role}-clear`}
              onClick={onClear}
              disabled={disabled || picking}
            >
              {ROLE_CLEAR_LABEL[role]}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

// The Tavola-wide settings screen. It edits the singleton through GET and PUT
// /api/tavola/settings with one connection row per role plus Debug, the
// Portraits choice, and the automatic-painting default. Every field rides the
// same edit copy, so Save preserves untouched fields; a failed or conflicting
// save keeps every edit.
export function TavolaSettingsView({
  capabilityProps,
  onAnnounce,
  onBack,
  testIdPrefix = "tavola-settings",
}: {
  capabilityProps: TavolaCapabilityProps;
  onAnnounce: (message: string) => void;
  onBack?: () => void;
  testIdPrefix?: string;
}) {
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [editState, setEditState] = useState<TavolaSettingsEditState | null>(null);
  const [pickingRole, setPickingRole] = useState<TavolaSettingsRole | null>(null);
  const [pickerError, setPickerError] = useState<MappedError | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoadState("loading");
    setLoadError(null);
    getTavolaSettings(controller.signal)
      .then((response: TavolaSettingsResponse) => {
        if (cancelled) return;
        const settings: TavolaSettings = response.settings;
        setEditState(tavaSettingsEditBegin(settings, response.revision));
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

  const pickConnection = capabilityProps.ui?.pickConnection;

  const chooseRole = async (role: TavolaSettingsRole) => {
    if (typeof pickConnection !== "function" || !editState || pickingRole !== null) return;
    if (editState.status === "saving" || editState.status === "conflict") return;
    setPickingRole(role);
    setPickerError(null);
    try {
      const current = tavaRoleDefault(editState.edit, role);
      const result = await pickConnection({
        kind: rolePickerKind(role),
        value: current,
        title: ROLE_PICKER_TITLE[role],
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setEditState((previous) => (previous ? tavaSettingsEditSetRole(previous, role, value) : previous));
        onAnnounce(`${ROLE_LABEL[role]} connection selected. Select Save to keep it.`);
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setPickerError(mapped);
      onAnnounce(mapped.message);
    } finally {
      setPickingRole(null);
    }
  };

  const clearRole = (role: TavolaSettingsRole) => {
    if (!editState || editState.status === "saving" || editState.status === "conflict") return;
    setEditState((previous) => (previous ? tavaSettingsEditSetRole(previous, role, null) : previous));
    onAnnounce(`${ROLE_LABEL[role]} default cleared. Select Save to keep it.`);
  };

  const save = async () => {
    if (!editState || editState.status === "saving" || editState.status === "conflict") return;
    if (!tavaSettingsDirty(editState)) return;
    setEditState(tavaSettingsEditSaveStart(editState));
    setPickerError(null);
    try {
      const response = await putTavolaSettings(tavaSettingsSaveBody(editState));
      setEditState((previous) =>
        previous ? tavaSettingsEditSaveSuccess(previous, response.settings, response.revision) : previous,
      );
      onAnnounce("Tavola settings saved.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setEditState((previous) =>
          previous ? tavaSettingsEditSaveConflict(previous, mapped.currentRevision) : previous,
        );
        onAnnounce("Tavola settings changed elsewhere. Your edits were not saved.");
        return;
      }
      setEditState((previous) =>
        previous ? tavaSettingsEditSaveFailure(previous, mapped.message) : previous,
      );
      onAnnounce(`Tavola settings were not saved. ${mapped.message}`);
    }
  };

  const discard = () => {
    if (!editState || editState.status === "saving") return;
    setEditState(tavaSettingsEditDiscard(editState));
    setPickerError(null);
    onAnnounce("Tavola settings edits discarded.");
  };

  const reloadLatest = () => {
    setReloadKey((value) => value + 1);
  };

  const busy = editState?.status === "saving";
  const conflict = editState?.status === "conflict";
  const dirty = editState ? tavaSettingsDirty(editState) : false;

  return (
    <section
      className="tavola-section"
      aria-labelledby={`${testIdPrefix}-heading`}
      data-testid={`${testIdPrefix}-screen`}
    >
      {onBack ? (
        <div className="tavola-actions">
          <button type="button" data-testid={`${testIdPrefix}-back`} onClick={onBack}>
            Back to Campaigns
          </button>
        </div>
      ) : null}
      <h2 id={`${testIdPrefix}-heading`} data-testid={`${testIdPrefix}-heading`}>
        Tavola settings
      </h2>
      <p className="tavola-muted" data-testid={`${testIdPrefix}-intro`}>
        These defaults copy into each new campaign when it is created. Changing a default never changes a
        campaign that already exists.
      </p>

      {loadState === "loading" ? (
        <p data-testid={`${testIdPrefix}-loading`}>Loading Tavola settings.</p>
      ) : null}

      {loadState === "error" && loadError ? (
        <ErrorBox
          title="Could not load Tavola settings"
          error={loadError}
          testId={`${testIdPrefix}-load-error`}
        >
          <div className="tavola-actions">
            <button
              type="button"
              data-testid={`${testIdPrefix}-retry`}
              onClick={() => setReloadKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {loadState === "ready" && editState ? (
        <>
          {conflict ? (
            <div className="tavola-notice tavola-conflict" data-testid={`${testIdPrefix}-conflict`}>
              <p className="tavola-error-title">Tavola settings changed elsewhere</p>
              <p>
                Your edits are still here and were not saved. Reload the latest values before you save again.
                Reloading replaces your unsaved edits.
              </p>
              {editState.currentRevision !== null ? (
                <p className="tavola-muted">The current revision is {editState.currentRevision}.</p>
              ) : null}
              <div className="tavola-actions">
                <button type="button" data-testid={`${testIdPrefix}-reload-latest`} onClick={reloadLatest}>
                  Reload latest
                </button>
              </div>
            </div>
          ) : null}

          {editState.status === "error" && editState.message ? (
            <ErrorBox
              title="Could not save Tavola settings"
              error={clientError(editState.message)}
              testId={`${testIdPrefix}-error`}
            />
          ) : null}

          {editState.status === "saved" && editState.message ? (
            <p className="tavola-notice" data-testid={`${testIdPrefix}-saved`}>
              {editState.message}
            </p>
          ) : null}

          {pickerError ? (
            <ErrorBox
              title="Could not choose the connection"
              error={pickerError}
              testId={`${testIdPrefix}-picker-error`}
            />
          ) : null}

          <div className="tavola-section" data-testid={`${testIdPrefix}-models-group`}>
            <h3>Models</h3>
            {TAVOLA_SETTING_ROLES.map((role) => (
              <RoleRow
                key={role}
                role={role}
                value={tavaRoleDefault(editState.edit, role)}
                disabled={busy || conflict || pickingRole !== null}
                picking={pickingRole === role}
                onPick={() => void chooseRole(role)}
                onClear={() => clearRole(role)}
                capabilityProps={capabilityProps}
                testIdPrefix={testIdPrefix}
              />
            ))}
          </div>

          <div className="tavola-card" data-testid={`${testIdPrefix}-debug-row`}>
            <h4>Debugging</h4>
            <div className="tavola-field">
              <label htmlFor={`${testIdPrefix}-debug`}>
                <input
                  id={`${testIdPrefix}-debug`}
                  type="checkbox"
                  data-testid={`${testIdPrefix}-debug`}
                  checked={editState.edit.storeRawModelOutput === true}
                  onChange={(event) => {
                    const value = event.target.checked;
                    setEditState((previous) =>
                      previous ? tavaSettingsEditSetDebug(previous, value) : previous,
                    );
                  }}
                  disabled={busy || conflict}
                />{" "}
                {STORE_RAW_MODEL_OUTPUT_LABEL}
              </label>
              <p className="tavola-muted" data-testid={`${testIdPrefix}-debug-help`}>
                {STORE_RAW_MODEL_OUTPUT_HELP}
              </p>
            </div>
          </div>

          <div className="tavola-card" data-testid={`${testIdPrefix}-portraits-row`}>
            <h4>Portraits</h4>
            <p className="tavola-muted" data-testid={`${testIdPrefix}-portraits-help`}>
              How many images a new person painting requests. Applies to new paintings only; campaigns never
              copy this setting, and place paintings stay one image.
            </p>
            <div className="tavola-field">
              <label htmlFor={`${testIdPrefix}-portraits-one`}>
                <input
                  id={`${testIdPrefix}-portraits-one`}
                  type="radio"
                  name={`${testIdPrefix}-portraits`}
                  data-testid={`${testIdPrefix}-portraits-one`}
                  checked={editState.edit.portraits === "one"}
                  onChange={() => {
                    setEditState((previous) =>
                      previous ? tavaSettingsEditSetPortraits(previous, "one") : previous,
                    );
                  }}
                  disabled={busy || conflict}
                />{" "}
                One image (default)
              </label>
            </div>
            <div className="tavola-field">
              <label htmlFor={`${testIdPrefix}-portraits-two`}>
                <input
                  id={`${testIdPrefix}-portraits-two`}
                  type="radio"
                  name={`${testIdPrefix}-portraits`}
                  data-testid={`${testIdPrefix}-portraits-two`}
                  checked={editState.edit.portraits === "two"}
                  onChange={() => {
                    setEditState((previous) =>
                      previous ? tavaSettingsEditSetPortraits(previous, "two") : previous,
                    );
                  }}
                  disabled={busy || conflict}
                />{" "}
                Two images (a head portrait, then a full body that references it)
              </label>
            </div>
            <p className="tavola-muted" data-testid={`${testIdPrefix}-portraits-cost`}>
              Cost per person painting: {artRequestCostCopy(editState.edit.portraits)}.
            </p>
          </div>

          <div className="tavola-card" data-testid={`${testIdPrefix}-auto-paint-row`}>
            <h4>Automatic painting</h4>
            <p className="tavola-muted" data-testid={`${testIdPrefix}-auto-paint-help`}>
              New campaigns start with automatic painting on or off, copied once at creation. Changing this
              default never changes a campaign that already exists; each campaign keeps its own switch in
              Campaign settings.
            </p>
            <div className="tavola-field">
              <label htmlFor={`${testIdPrefix}-auto-paint`}>
                <input
                  id={`${testIdPrefix}-auto-paint`}
                  type="checkbox"
                  data-testid={`${testIdPrefix}-auto-paint`}
                  checked={editState.edit.paintAutomatically === true}
                  onChange={(event) => {
                    const value = event.target.checked;
                    setEditState((previous) =>
                      previous ? tavaSettingsEditSetPaintAutomatically(previous, value) : previous,
                    );
                  }}
                  disabled={busy || conflict}
                />{" "}
                Paint new places and people automatically in new campaigns
              </label>
            </div>
            <p className="tavola-muted" data-testid={`${testIdPrefix}-auto-paint-cost`}>
              Cost per automatic painting: {artAutoRequestCostCopy(editState.edit.portraits)}.
            </p>
          </div>

          <div className="tavola-actions">
            <button
              type="button"
              className="tavola-primary"
              data-testid={`${testIdPrefix}-save`}
              onClick={() => void save()}
              disabled={busy || conflict || !dirty}
            >
              {busy ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              data-testid={`${testIdPrefix}-discard`}
              onClick={discard}
              disabled={busy || !dirty}
            >
              Discard
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
