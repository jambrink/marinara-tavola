import { useEffect, useRef, useState } from "react";
import type { FeedbackRating, TurnFeedback } from "../../core/annotations.ts";
import { getTurnFeedback, patchTurnFeedback, toMappedError, type TurnFeedbackPatchInput } from "../api.ts";
import {
  desiredForNoteDelete,
  desiredForNoteSave,
  desiredForRatingToggle,
  turnNoteDraftStorageKey,
  validateTurnNoteText,
  type MappedError,
  type TurnNoteTextError,
} from "../pure.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";

// In-memory draft fallback for browsers that block session storage. The Map
// lives outside the component so a draft survives Turn switches inside the
// page session. It is bounded so a long session cannot grow it without limit.
const MEMORY_DRAFTS_MAX = 50;
const memoryDrafts = new Map<string, string>();

function readDraft(key: string): string {
  const stored = readSessionValue(key);
  if (stored !== null) return stored;
  return memoryDrafts.get(key) ?? "";
}

function writeDraft(key: string, value: string): void {
  if (value === "") {
    clearDraft(key);
    return;
  }
  writeSessionValue(key, value);
  memoryDrafts.delete(key);
  memoryDrafts.set(key, value);
  while (memoryDrafts.size > MEMORY_DRAFTS_MAX) {
    const oldest = memoryDrafts.keys().next().value;
    if (oldest === undefined) break;
    memoryDrafts.delete(oldest);
  }
}

function clearDraft(key: string): void {
  writeSessionValue(key, null);
  memoryDrafts.delete(key);
}

const TEXT_ERROR_LABEL: Record<TurnNoteTextError, string> = {
  empty: "The note is blank. Write some text, or use Delete to remove a saved note.",
  too_long: "The note is too long. Notes keep at most 500 characters.",
};

type LoadState = "loading" | "ready" | "error";

export function TurnNotesControl({
  campaignId,
  turnId,
  onAnnounce,
}: {
  campaignId: string;
  turnId: string;
  onAnnounce: (message: string) => void;
}) {
  const draftKey = turnNoteDraftStorageKey(campaignId, turnId);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmed, setConfirmed] = useState<TurnFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<MappedError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [text, setText] = useState("");
  const [textError, setTextError] = useState<TurnNoteTextError | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const actionControllerRef = useRef<AbortController | null>(null);

  // The initial read aborts when the Turn changes or the control unmounts,
  // so an old response never annotates a new Turn. Background loads do not
  // announce.
  useEffect(() => {
    const controller = new AbortController();
    setLoadState("loading");
    setLoadError(null);
    getTurnFeedback(campaignId, turnId, controller.signal)
      .then((feedback) => {
        if (controller.signal.aborted) return;
        setConfirmed(feedback);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(toMappedError(error));
        setLoadState("error");
      });
    return () => controller.abort();
  }, [campaignId, turnId, loadAttempt]);

  // Any in-flight action request aborts on unmount.
  useEffect(() => {
    return () => actionControllerRef.current?.abort();
  }, []);

  const ready = loadState === "ready";
  const disabled = busy || !ready;

  // A stale revision never overwrites silently. The current server value is
  // read fresh, and the next explicit action sends the fresh revision.
  const handleActionError = async (
    error: unknown,
    controller: AbortController,
    operation: "rating" | "note" | "delete",
  ) => {
    const mapped = toMappedError(error);
    if (mapped.status === 409 && mapped.kind === "conflict") {
      setConflict(true);
      setConfirmDelete(false);
      try {
        const current = await getTurnFeedback(campaignId, turnId, controller.signal);
        if (controller.signal.aborted) return;
        setConfirmed(current);
        setNotice(
          operation === "rating"
            ? "The rating changed elsewhere. The current value is shown. Select a thumb again to replace it."
            : operation === "delete"
              ? "The feedback changed elsewhere. The current value is shown. Delete again to remove the note."
              : "The feedback changed elsewhere. The current value is shown. Save again to replace it with your text.",
        );
      } catch (refreshError: unknown) {
        if (controller.signal.aborted) return;
        setActionError(toMappedError(refreshError));
      }
      return;
    }
    setActionError(mapped);
  };

  const runPatch = async (
    input: TurnFeedbackPatchInput,
    operation: "rating" | "note" | "delete",
    onSaved: (saved: TurnFeedback | null) => void,
  ) => {
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const saved = await patchTurnFeedback(campaignId, turnId, input, controller.signal);
      if (controller.signal.aborted) return;
      setConfirmed(saved);
      setConflict(false);
      onSaved(saved);
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      await handleActionError(error, controller, operation);
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const toggleRating = (clicked: FeedbackRating) => {
    if (disabled) return;
    const desired = desiredForRatingToggle(confirmed, clicked);
    void runPatch(
      {
        rating: desired.rating,
        note: desired.note,
        expectedFeedbackRevision: confirmed?.feedbackRevision ?? null,
      },
      "rating",
      (saved) => {
        const message =
          saved?.rating === "up"
            ? "Thumbs up saved."
            : saved?.rating === "down"
              ? "Thumbs down saved."
              : "Rating cleared.";
        onAnnounce(message);
      },
    );
  };

  const openEditor = () => {
    if (disabled) return;
    setActionError(null);
    setNotice(null);
    setConflict(false);
    setTextError(null);
    setConfirmDelete(false);
    const draft = readDraft(draftKey);
    setText(draft !== "" ? draft : (confirmed?.note ?? ""));
    setEditorOpen(true);
  };

  const cancelEditor = () => {
    // Cancel collapses the editor and keeps the unsaved draft in storage.
    setEditorOpen(false);
    setTextError(null);
    setConflict(false);
    setNotice(null);
  };

  const saveNote = () => {
    if (disabled) return;
    const checked = validateTurnNoteText(text);
    if (!checked.ok) {
      setTextError(checked.error);
      return;
    }
    const desired = desiredForNoteSave(confirmed, checked.value);
    void runPatch(
      {
        rating: desired.rating,
        note: desired.note,
        expectedFeedbackRevision: confirmed?.feedbackRevision ?? null,
      },
      "note",
      () => {
        // A confirmed save clears the draft. The editor stays open with the
        // saved text so focus and scroll do not move.
        clearDraft(draftKey);
        setTextError(null);
        setNotice("Note saved.");
        onAnnounce("Note saved.");
      },
    );
  };

  const deleteNote = () => {
    if (disabled) return;
    const desired = desiredForNoteDelete(confirmed);
    void runPatch(
      {
        rating: desired.rating,
        note: desired.note,
        expectedFeedbackRevision: confirmed?.feedbackRevision ?? null,
      },
      "delete",
      () => {
        clearDraft(draftKey);
        setConfirmDelete(false);
        onAnnounce("Note deleted.");
      },
    );
  };

  const savedNote = confirmed?.note ?? null;

  return (
    <div className="tavola-turn-notes" data-testid="turn-notes">
      <div className="tavola-actions" data-testid="turn-notes-row">
        <button
          type="button"
          data-testid="turn-notes-up"
          aria-pressed={confirmed?.rating === "up"}
          disabled={disabled}
          onClick={() => toggleRating("up")}
        >
          Thumbs up
        </button>
        <button
          type="button"
          data-testid="turn-notes-down"
          aria-pressed={confirmed?.rating === "down"}
          disabled={disabled}
          onClick={() => toggleRating("down")}
        >
          Thumbs down
        </button>
        <button type="button" data-testid="turn-notes-open" disabled={disabled} onClick={openEditor}>
          {savedNote !== null ? "Edit note" : "Add note"}
        </button>
      </div>
      {loadState === "loading" ? (
        <p className="tavola-muted" data-testid="turn-notes-loading">
          Loading.
        </p>
      ) : null}
      {loadState === "error" && loadError ? (
        <div className="tavola-notice tavola-error-box" data-testid="turn-notes-load-error">
          <p className="tavola-error-text">{loadError.message}</p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="turn-notes-retry"
              onClick={() => setLoadAttempt((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </div>
      ) : null}
      {savedNote !== null && !editorOpen ? (
        <div data-testid="turn-notes-saved">
          <p className="tavola-turn-note-text" data-testid="turn-notes-note">
            {savedNote}
          </p>
          <div className="tavola-actions">
            <button type="button" data-testid="turn-notes-edit" disabled={disabled} onClick={openEditor}>
              Edit
            </button>
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  data-testid="turn-notes-delete-confirm"
                  disabled={disabled}
                  onClick={deleteNote}
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  data-testid="turn-notes-delete-cancel"
                  disabled={disabled}
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="turn-notes-delete"
                disabled={disabled}
                onClick={() => {
                  setActionError(null);
                  setNotice(null);
                  setConfirmDelete(true);
                }}
              >
                Delete
              </button>
            )}
          </div>
        </div>
      ) : null}
      {editorOpen ? (
        <div className="tavola-field" data-testid="turn-notes-editor">
          <label htmlFor="tavola-turn-note-text">Note</label>
          <textarea
            id="tavola-turn-note-text"
            data-testid="turn-notes-text"
            rows={3}
            value={text}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value);
              setTextError(null);
              writeDraft(draftKey, event.target.value);
            }}
          />
          {textError ? (
            <p className="tavola-error-text" data-testid="turn-notes-text-error">
              {TEXT_ERROR_LABEL[textError]}
            </p>
          ) : null}
          <div className="tavola-actions">
            <button type="button" data-testid="turn-notes-save" disabled={busy} onClick={saveNote}>
              {conflict ? "Overwrite with my draft" : "Save note"}
            </button>
            <button type="button" data-testid="turn-notes-cancel" disabled={busy} onClick={cancelEditor}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className="tavola-muted" data-testid="turn-notes-notice">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p className="tavola-error-text" data-testid="turn-notes-error">
          {actionError.message}
        </p>
      ) : null}
    </div>
  );
}
