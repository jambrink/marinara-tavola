import { useEffect, useRef, useState } from "react";
import { artAutoRequestCostCopy } from "../../core/art-generation.ts";
import { putArtAuto, toMappedError, type ArtAutoView } from "../api.ts";
import type { MappedError } from "../pure.ts";
import { ErrorBox } from "../views/shared.tsx";
import type { AutomaticPaintController } from "./auto-controller.ts";
import {
  AUTO_COPY,
  artAutoEditBegin,
  artAutoEditDiscard,
  artAutoEditDirty,
  artAutoEditRebase,
  artAutoEditSaveConflict,
  artAutoEditSaveFailure,
  artAutoEditSaveStart,
  artAutoEditSaveSuccess,
  artAutoEditSetEnabled,
  artAutoResumeBlocked,
  artAutoResumeBody,
  artAutoSaveBody,
  autoStoppedSettingsCopy,
  type ArtAutoEditState,
} from "./auto-plan.ts";
import type { PortraitModeGate } from "./person-paint-run.ts";

// The per-campaign Automatic painting control in Campaign settings (item 2,
// checkpoint C3b). It edits the tava-art-auto document through GET/PUT
// art-auto under its own revision CAS, separate from the Campaign revision,
// with its own staged edit, save, discard, conflict, and failure handling. The
// switch save carries the read stopped record unchanged, so enabling alone
// never clears a stop; only the explicit Resume action durably clears stopped
// first and then continues the controller. Passive re-reads never overwrite a
// dirty edit.

export function AutoPaintSettingsCard({
  campaignId,
  imageConnectionId,
  artAuto,
  artAutoStatus,
  refreshArtAuto,
  controller,
  portraitMode,
  onArtAutoChange,
  onAnnounce,
}: {
  campaignId: string;
  imageConnectionId: string | null;
  artAuto: ArtAutoView | null;
  artAutoStatus: "loading" | "ready" | "error";
  refreshArtAuto: () => Promise<ArtAutoView | null>;
  controller: AutomaticPaintController | null;
  portraitMode: PortraitModeGate;
  onArtAutoChange: (view: ArtAutoView) => void;
  onAnnounce: (message: string) => void;
}) {
  const [editState, setEditState] = useState<ArtAutoEditState | null>(() =>
    artAuto ? artAutoEditBegin(artAuto) : null,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<MappedError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Live refs and an edit sequence keep async saves and passive re-reads from
  // overwriting edits made after a request started.
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const editSeqRef = useRef(0);

  // Re-base onto the root's read state only while the player has no unsaved
  // edit and no save in flight. A dirty edit survives passive re-reads; its
  // save then conflicts honestly if the revision moved.
  useEffect(() => {
    if (artAuto === null) return;
    if (dirtyRef.current || savingRef.current) return;
    setEditState((previous) => (previous ? artAutoEditRebase(previous, artAuto) : artAutoEditBegin(artAuto)));
    setSaveError(null);
  }, [artAuto]);

  const setEnabled = (value: boolean) => {
    if (savingRef.current) return;
    dirtyRef.current = true;
    editSeqRef.current += 1;
    setSaveError(null);
    setNotice(null);
    setEditState((previous) => (previous ? artAutoEditSetEnabled(previous, value) : previous));
  };

  const save = async () => {
    const state = editState;
    if (!state || savingRef.current || !artAutoEditDirty(state)) return;
    const seqAtStart = editSeqRef.current;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    setEditState(artAutoEditSaveStart(state));
    try {
      const saved = await putArtAuto(campaignId, artAutoSaveBody(state));
      onArtAutoChange(saved);
      if (editSeqRef.current === seqAtStart) {
        dirtyRef.current = false;
        setEditState((previous) => (previous ? artAutoEditSaveSuccess(previous, saved) : previous));
        setNotice("Automatic painting setting saved.");
        onAnnounce("Automatic painting setting saved.");
      } else {
        setNotice("Saved earlier changes. Newer edits are still unsaved.");
        onAnnounce("Earlier automatic painting changes saved. Newer edits are still unsaved.");
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setEditState((previous) =>
          previous ? artAutoEditSaveConflict(previous, mapped.currentRevision) : previous,
        );
        onAnnounce("The automatic painting setting changed elsewhere. Your edit was not saved.");
        return;
      }
      setSaveError(mapped);
      setEditState((previous) => (previous ? artAutoEditSaveFailure(previous, mapped.message) : previous));
      onAnnounce(`The automatic painting setting was not saved. ${mapped.message}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const discard = () => {
    if (savingRef.current || !editState) return;
    editSeqRef.current += 1;
    dirtyRef.current = false;
    setSaveError(null);
    setNotice(null);
    setEditState(artAutoEditDiscard(editState));
    onAnnounce("Automatic painting edit discarded.");
  };

  const reloadLatest = async () => {
    if (savingRef.current) return;
    const view = await refreshArtAuto();
    if (view === null) {
      onAnnounce("The automatic painting setting could not be reloaded.");
      return;
    }
    editSeqRef.current += 1;
    dirtyRef.current = false;
    setSaveError(null);
    setNotice(null);
    setEditState(artAutoEditBegin(view));
    onAnnounce("Reloaded the latest automatic painting setting. Your unsaved edit was replaced.");
  };

  // Resume durably clears the stopped record first (its own CAS write), then
  // continues the controller fire-and-forget. The controller re-reads the
  // document itself, so it observes the cleared stop either way. A dirty
  // switch edit blocks Resume: the staged edit is saved or discarded first, so
  // Resume never discards it.
  const resume = async () => {
    const state = editState;
    if (!state || state.read.artAuto.stopped === null || artAutoResumeBlocked(state, savingRef.current)) {
      return;
    }
    const seqAtStart = editSeqRef.current;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const saved = await putArtAuto(campaignId, artAutoResumeBody(state));
      onArtAutoChange(saved);
      if (editSeqRef.current === seqAtStart) {
        dirtyRef.current = false;
        setEditState((previous) => (previous ? artAutoEditSaveSuccess(previous, saved) : previous));
      }
      onAnnounce("Automatic painting resumed.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setEditState((previous) =>
          previous ? artAutoEditSaveConflict(previous, mapped.currentRevision) : previous,
        );
        onAnnounce("The automatic painting setting changed elsewhere. Resume was not saved.");
        return;
      }
      setSaveError(mapped);
      setEditState((previous) => (previous ? artAutoEditSaveFailure(previous, mapped.message) : previous));
      onAnnounce(`Automatic painting was not resumed. ${mapped.message}`);
      return;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    void controller?.resume();
  };

  const retryLoad = async () => {
    const view = await refreshArtAuto();
    if (view !== null) {
      editSeqRef.current += 1;
      dirtyRef.current = false;
      setEditState(artAutoEditBegin(view));
    }
  };

  const busy = saving;
  const dirty = editState ? artAutoEditDirty(editState) : false;
  const conflict = editState?.status === "conflict";
  const stopped = editState?.read.artAuto.stopped ?? null;
  const enabled = editState?.edit.paintAutomatically ?? false;
  const costCopy = portraitMode.status === "ready" ? artAutoRequestCostCopy(portraitMode.mode) : null;

  return (
    <section
      className="tavola-card"
      aria-labelledby="tavola-settings-auto-paint-heading"
      data-testid="settings-auto-paint-card"
    >
      <h4 id="tavola-settings-auto-paint-heading">Automatic painting</h4>
      <p className="tavola-muted" data-testid="settings-auto-paint-help">
        Tavola can paint new places and people on its own while you read. This switch applies to this campaign
        on every device. Each campaign keeps its own switch; the Tavola-wide default only copies into new
        campaigns at creation.
      </p>

      {artAutoStatus === "loading" && editState === null ? (
        <p className="tavola-muted" data-testid="settings-auto-paint-loading">
          Loading the automatic painting setting.
        </p>
      ) : null}
      {artAutoStatus === "error" && editState === null ? (
        <div className="tavola-notice" data-testid="settings-auto-paint-load-error">
          <p>The automatic painting setting could not be loaded. No automatic painting runs.</p>
          <div className="tavola-actions">
            <button type="button" data-testid="settings-auto-paint-retry" onClick={() => void retryLoad()}>
              Retry
            </button>
          </div>
        </div>
      ) : null}

      {editState ? (
        <>
          {conflict ? (
            <div className="tavola-notice tavola-conflict" data-testid="settings-auto-paint-conflict">
              <p className="tavola-error-title">The automatic painting setting changed elsewhere</p>
              <p>Your edit is still here and was not saved. Reload the latest value before you save again.</p>
              {editState.currentRevision !== null ? (
                <p className="tavola-muted">The current revision is {editState.currentRevision}.</p>
              ) : null}
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="settings-auto-paint-reload-latest"
                  onClick={() => void reloadLatest()}
                  disabled={busy}
                >
                  Reload latest
                </button>
              </div>
            </div>
          ) : null}
          {saveError ? (
            <ErrorBox
              title="Could not save the automatic painting setting"
              error={saveError}
              testId="settings-auto-paint-error"
              reason={saveError.code ?? saveError.kind}
            />
          ) : null}
          {notice ? (
            <p className="tavola-muted" data-testid="settings-auto-paint-notice">
              {notice}
            </p>
          ) : null}

          <div className="tavola-field">
            <label htmlFor="tavola-settings-auto-paint-toggle">
              <input
                id="tavola-settings-auto-paint-toggle"
                type="checkbox"
                data-testid="settings-auto-paint-toggle"
                checked={enabled}
                onChange={(event) => setEnabled(event.target.checked)}
                disabled={busy || conflict}
              />{" "}
              Paint automatically in this campaign
            </label>
          </div>

          {!enabled ? (
            <p className="tavola-muted" data-testid="settings-auto-paint-off-copy">
              {AUTO_COPY.importPolicy}
            </p>
          ) : null}
          {enabled && imageConnectionId === null ? (
            <p className="tavola-notice" data-testid="settings-auto-paint-no-connection">
              {AUTO_COPY.noConnectionSettings}
            </p>
          ) : null}
          {stopped !== null ? (
            <div className="tavola-notice" data-testid="settings-auto-paint-stopped">
              <p data-testid="settings-auto-paint-stopped-copy">{autoStoppedSettingsCopy(stopped)}</p>
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="settings-auto-paint-resume"
                  onClick={() => void resume()}
                  disabled={artAutoResumeBlocked(editState, busy)}
                >
                  {AUTO_COPY.resumeAction}
                </button>
              </div>
              {dirty ? (
                <p className="tavola-muted" data-testid="settings-auto-paint-resume-dirty-hint">
                  Save or discard your switch edit before resuming.
                </p>
              ) : null}
            </div>
          ) : null}
          {costCopy !== null ? (
            <p className="tavola-muted" data-testid="settings-auto-paint-cost">
              Cost per automatic painting: {costCopy}.
            </p>
          ) : null}

          <div className="tavola-actions">
            <button
              type="button"
              className="tavola-primary"
              data-testid="settings-auto-paint-save"
              onClick={() => void save()}
              disabled={busy || conflict || !dirty}
            >
              {busy ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              data-testid="settings-auto-paint-discard"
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
