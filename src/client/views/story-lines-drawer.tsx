import { useEffect, useRef, useState } from "react";
import {
  branchActionAvailability,
  branchExplainText,
  branchTurnLabel,
  defaultBranchNameFor,
  lineForkMetaText,
  lineRowSubText,
  lineSwitchAvailability,
  lineSwitchBusyReason,
  normalizeBranchNameInput,
  LINES_MAX,
} from "../reader/lines.ts";
import { chapterCombinedTitle, timeLabel, turnChapterRef } from "../reader/model.ts";
import type { ReaderTurnView } from "../reader/types.ts";
import type { LineSummaryView } from "../api.ts";

export function LinesDrawerBody({
  lines,
  activeLineId,
  fallbackLines,
  loadedTurns,
  maxLines = LINES_MAX,
  busy,
  busyLineId = null,
  turnJobActive,
  sending,
  resolutionJobActive,
  error,
  onSelectLine,
  onOpenCurrentLine,
}: {
  lines: readonly LineSummaryView[];
  fallbackLines: readonly { id: string; name: string; forkTurnId: string; tipTurnId: string }[];
  activeLineId: string | null;
  loadedTurns: readonly ReaderTurnView[];
  maxLines?: number;
  busy: boolean;
  busyLineId?: string | null;
  turnJobActive: boolean;
  sending: boolean;
  resolutionJobActive: boolean;
  error: string | null;
  onSelectLine: (lineId: string) => void;
  onOpenCurrentLine: () => void;
}) {
  const rows: readonly LineSummaryView[] =
    lines.length > 0
      ? lines
      : fallbackLines.map((line) => ({
          id: line.id,
          name: line.name,
          forkTurnId: line.forkTurnId,
          tipTurnId: line.tipTurnId,
          fork: null,
          tip: null,
        }));
  const activeId = activeLineId;
  const busyReason = lineSwitchBusyReason({ turnJobActive, sending, resolutionJobActive, actionBusy: busy });

  return (
    <div data-testid="lines-panel">
      <p className="lines-intro">
        One line is open at a time. Switching moves you to that line&apos;s latest turn; every line keeps its
        own turns. Lines in other chapters stay stored in their own chapters.
      </p>
      {rows.length >= maxLines ? (
        <p className="drawer-meta" data-testid="lines-cap-note">
          You have {maxLines} lines, the most a campaign can keep. You can still read and switch between these
          lines.
        </p>
      ) : null}
      <ul className="recap-list" data-testid="lines-list">
        {rows.map((line, index) => {
          const isCurrent = activeId !== null ? line.id === activeId : false;
          const availability = lineSwitchAvailability({
            isCurrent,
            turnJobActive,
            sending,
            resolutionJobActive,
            actionBusy: busy,
          });
          return (
            <li key={line.id}>
              <button
                type="button"
                className="recap-btn line-row"
                data-testid="line-row"
                data-line-id={line.id}
                aria-current={isCurrent ? "true" : undefined}
                disabled={!availability.canSelect}
                onClick={() => (isCurrent ? onOpenCurrentLine() : onSelectLine(line.id))}
              >
                <span className="recap-meta">
                  {lineForkMetaText(line, index, isCurrent, loadedTurns)}
                  {busyLineId === line.id ? " · opening…" : ""}
                </span>
                <span className="recap-text">
                  <b>{line.name}</b>
                </span>
                <span className="line-row-sub">
                  {lineRowSubText(line, loadedTurns, { showChapter: true })}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {busyReason ? (
        <p className="drawer-meta" data-testid="lines-busy-note">
          {busyReason}
        </p>
      ) : null}
      {rows.length <= 1 ? (
        <p className="lines-alone" data-testid="lines-alone-note">
          Only one line so far. Open a turn&apos;s Here &amp; Now and choose Branch from this turn to start
          another.
        </p>
      ) : null}
      {error ? (
        <p className="tavola-error-text" role="alert" data-testid="lines-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function BranchDrawerBody({
  turn,
  activeLineName,
  laterCount,
  fromEarlierPage,
  lineCount,
  linesMax = LINES_MAX,
  turnJobActive,
  sending,
  resolutionJobActive,
  busy,
  error,
  onCancel,
  onBack,
  showBack,
  onStart,
}: {
  turn: ReaderTurnView;
  activeLineName: string;
  laterCount: number | null;
  fromEarlierPage: boolean;
  lineCount: number;
  linesMax?: number;
  turnJobActive: boolean;
  sending: boolean;
  resolutionJobActive: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onBack: () => void;
  showBack: boolean;
  onStart: (name: string) => void;
}) {
  const fallback = defaultBranchNameFor(turn.storyPoint);
  const [name, setName] = useState(fallback);
  const [nameError, setNameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);

  const availability = branchActionAvailability({
    fromTurnLoaded: true,
    turnJobActive,
    sending,
    resolutionJobActive,
    actionBusy: busy,
    lineCount,
    linesMax,
  });
  const submit = () => {
    if (!availability.canRun || busy) return;
    const checked = normalizeBranchNameInput(name, fallback);
    if (!checked.ok) {
      setNameError(checked.error);
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    setNameError(null);
    onStart(checked.name);
  };

  return (
    <div data-testid="branch-panel" data-turn-id={turn.id}>
      {showBack ? (
        <div className="drawer-subnav">
          <button type="button" className="drawer-link" onClick={onBack} disabled={busy}>
            ← Back
          </button>
          <span className="drawer-meta">{branchTurnLabel(turn.storyPoint)}</span>
        </div>
      ) : null}
      <p className="drawer-loc">{turn.scene.location}</p>
      <p className="drawer-meta">
        {timeLabel(turn.scene.time)} ·{" "}
        {chapterCombinedTitle(turnChapterRef(turn).story, turnChapterRef(turn).chapter)} · continue from{" "}
        {branchTurnLabel(turn.storyPoint)}
      </p>
      <p className="person-summary">
        {branchExplainText({
          fromLabel: branchTurnLabel(turn.storyPoint),
          activeLineName,
          laterCount,
          fromEarlierPage,
        })}
      </p>
      <label className="branch-form-label" htmlFor="tavola-branch-name">
        Line name
      </label>
      <input
        ref={inputRef}
        id="tavola-branch-name"
        type="text"
        className="branch-name-input"
        data-testid="branch-name-input"
        value={name}
        maxLength={160}
        disabled={busy || availability.atCap}
        onChange={(event) => {
          setName(event.target.value);
          setNameError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          }
        }}
      />
      {nameError ? (
        <p className="tavola-error-text" role="alert" data-testid="branch-name-error">
          {nameError}
        </p>
      ) : null}
      {availability.reason ? (
        <p className="drawer-meta" data-testid="branch-unavailable-reason">
          {availability.reason}
        </p>
      ) : null}
      {error ? (
        <p className="tavola-error-text" role="alert" data-testid="branch-error">
          {error}
        </p>
      ) : null}
      <div className="fail-actions">
        <button
          type="button"
          className="btn secondary"
          data-testid="branch-cancel"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          data-testid="branch-start"
          disabled={!availability.canRun || busy}
          onClick={submit}
        >
          {busy ? "Starting…" : "Start the line"}
        </button>
      </div>
    </div>
  );
}

export function MarkedDrawerBody({
  turns,
  loading,
  error,
  onRetry,
  onJumpTurn,
}: {
  turns: readonly ReaderTurnView[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onJumpTurn: (turnId: string, trigger: HTMLButtonElement | null) => void;
}) {
  return (
    <div data-testid="marked-panel">
      <p className="drawer-meta">
        Turns you marked with the bookmark on this line up to this page. Only you see these.
      </p>
      {loading ? <p className="drawer-meta">Loading marked turns…</p> : null}
      {error ? (
        <div className="stream-error" data-testid="marked-error">
          <p>{error}</p>
          <button type="button" className="btn secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      {!loading && !error && turns.length === 0 ? (
        <p className="drawer-meta" data-testid="marked-empty">
          Tap the bookmark beside a turn&apos;s label, and the turn is kept here.
        </p>
      ) : null}
      {turns.length > 0 ? (
        <ul className="recap-list marked-list" data-testid="marked-list">
          {turns.map((turn) => {
            const ref = turnChapterRef(turn);
            return (
              <li key={turn.id}>
                <button
                  type="button"
                  className="recap-btn marked-btn"
                  data-testid="marked-item"
                  data-turn-id={turn.id}
                  onClick={(event) => onJumpTurn(turn.id, event.currentTarget)}
                >
                  <span className="recap-meta">
                    {chapterCombinedTitle(ref.story, ref.chapter)} · {timeLabel(turn.scene.time)} ·{" "}
                    {turn.scene.location}
                  </span>
                  <span className="recap-text">{turn.recap}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
