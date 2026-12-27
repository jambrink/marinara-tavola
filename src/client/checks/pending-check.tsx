import { CHECK_NATURAL_NOTE, type PublicCheckView } from "../../core/check.ts";
import type { OpeningJobView } from "../api.ts";
import { jobCancelAvailable, pendingCheckBackOffAllowed } from "../pure.ts";
import { ErrorBox } from "../views/shared.tsx";
import type { MappedError } from "../pure.ts";
import { WaitingDetails } from "../views/waiting-details.tsx";
import { Die20, TumblingDie } from "./dice.tsx";
import { pendingCheckPresentation } from "./model.ts";

export interface PendingCheckPanelProps {
  check: PublicCheckView;
  actionText: string | null;
  canResolve: boolean;
  resolutionRunning: boolean;
  disabledReason: string | null;
  reducedMotion: boolean;
  job: OpeningJobView | null;
  elapsedMs: number;
  narratorLabel: string | null;
  cancelling: boolean;
  cancelBlocked: string | null;
  pollError: MappedError | null;
  onRoll: () => void;
  onBackOff: () => void;
  onCancel: () => void;
  onPollRetry: () => void;
  panelRef?: (node: HTMLElement | null) => void;
  rollButtonRef?: (node: HTMLButtonElement | null) => void;
  highlightHint?: boolean;
}

export function PendingCheckPanel({
  check,
  actionText,
  canResolve,
  resolutionRunning,
  disabledReason,
  reducedMotion,
  job,
  elapsedMs,
  narratorLabel,
  cancelling,
  cancelBlocked,
  pollError,
  onRoll,
  onBackOff,
  onCancel,
  onPollRetry,
  panelRef,
  rollButtonRef,
  highlightHint = false,
}: PendingCheckPanelProps) {
  const p = pendingCheckPresentation(check);
  const titleId = `check-title-${p.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  return (
    <section
      className={`check-inline ${resolutionRunning ? "is-rolling" : "is-offered"}${resolutionRunning ? "" : " arrive"}${highlightHint ? " hint-point" : ""}`}
      aria-labelledby={titleId}
      data-testid="pending-check"
      ref={panelRef}
      tabIndex={-1}
    >
      <p className="check-kicker" data-testid="check-kicker">
        The GM calls for a roll
      </p>
      <div className="check-heading">
        <h3 className="check-title" id={titleId}>
          {p.title}
        </h3>
        <p className="check-odds">
          <strong>{p.oddsText}</strong> success
        </p>
      </div>
      {actionText ? (
        <p className="check-action-line" data-testid="check-action">
          Your action: {actionText}
        </p>
      ) : null}
      <p className="check-stake" data-testid="check-stake">
        {p.stake}
      </p>
      <p className="check-rule" aria-label={p.ruleAria}>
        {p.strengthText ? <span className="check-strength">{p.strengthText}</span> : null}
        <span data-testid="check-target">{p.targetText}</span>
      </p>
      {p.edgeLineText ? (
        <p className="check-edge-line" data-testid="check-edge">
          {p.edgeLineText}
        </p>
      ) : null}
      <p className="check-natural-note" data-testid="check-natural-note">
        {CHECK_NATURAL_NOTE}
      </p>

      {resolutionRunning ? (
        <div className="check-running-wrap" data-testid="check-running">
          <div className="rolling-block">
            <TumblingDie reducedMotion={reducedMotion} />
            <div className="rolling-copy">
              {job ? (
                <WaitingDetails
                  elapsedMs={elapsedMs}
                  narratorLabel={narratorLabel}
                  testIdPrefix="check"
                  canCancel={jobCancelAvailable(job)}
                  phase={job.phase}
                  status={job.status}
                  cancelBlocked={cancelBlocked}
                  roll={job.roll ?? null}
                />
              ) : (
                <>
                  <p className="status-phase" data-testid="check-phase" data-phase="writing">
                    Rolling and writing
                  </p>
                  <p className="status-hint" data-testid="check-starting">
                    Starting the check resolution.
                  </p>
                </>
              )}
            </div>
            {jobCancelAvailable(job) ? (
              <button
                type="button"
                className="btn secondary"
                data-testid="check-cancel"
                onClick={onCancel}
                disabled={cancelling}
              >
                {cancelling ? "Cancelling..." : "Cancel"}
              </button>
            ) : null}
          </div>
          {pollError ? (
            <ErrorBox title="Could not get the turn status" error={pollError} testId="check-poll-error">
              <div className="tavola-actions">
                <button type="button" data-testid="check-poll-retry" onClick={onPollRetry}>
                  Retry
                </button>
              </div>
            </ErrorBox>
          ) : null}
        </div>
      ) : (
        <>
          <p
            className={`backoff-cost${p.backOffAllowed ? "" : " is-forced"}`}
            data-testid="check-back-off-notice"
          >
            {p.backOffNoticeText}
          </p>
          {p.forcedHint ? <p className="check-roll-hint">{p.forcedHint}</p> : null}
          <div className={`check-actions-row${p.backOffAllowed ? "" : " is-forced"}`}>
            {p.backOffAllowed ? (
              <button
                type="button"
                className="btn secondary"
                data-testid="check-back-off"
                disabled={!canResolve}
                onClick={onBackOff}
              >
                Back off
              </button>
            ) : null}
            <div className="roll-cta">
              <span className="die-box" aria-hidden="true">
                <Die20 />
              </span>
              <button
                type="button"
                className="btn primary roll-btn"
                data-testid="check-roll"
                aria-label="Roll"
                disabled={!canResolve}
                onClick={onRoll}
                ref={rollButtonRef}
              >
                <span>Roll</span>
                <small aria-hidden="true">{p.rollSubline}</small>
              </button>
            </div>
          </div>
          {!canResolve && disabledReason ? <p className="check-disabled-reason">{disabledReason}</p> : null}
        </>
      )}
    </section>
  );
}

export function StagedInstantCheckCard({
  check,
  rolling,
  reducedMotion,
  canResolve,
  onRoll,
}: {
  check: PublicCheckView;
  rolling: boolean;
  reducedMotion: boolean;
  canResolve: boolean;
  onRoll: () => void;
}) {
  const p = pendingCheckPresentation(check);
  return (
    <section
      className={`check-inline${rolling ? " is-rolling" : " is-offered"}`}
      aria-label={rolling ? "Rolling check" : p.title}
      data-testid="instant-check-card"
      data-phase={rolling ? "rolling" : "staged"}
    >
      <p className="check-kicker">The GM calls for a roll</p>
      <div className="check-heading">
        <h3 className="check-title">{p.title}</h3>
        <p className="check-odds">
          <strong>{p.oddsText}</strong> success
        </p>
      </div>
      <p className="check-stake" data-testid="check-stake">
        {p.stake}
      </p>
      <p className="check-rule" aria-label={p.ruleAria}>
        {p.strengthText ? <span className="check-strength">{p.strengthText}</span> : null}
        <span data-testid="check-target">{p.targetText}</span>
      </p>
      {rolling ? (
        <div className="rolling-block" data-testid="instant-check-running">
          <TumblingDie reducedMotion={reducedMotion} />
          <div className="rolling-copy">
            <p className="status-phase">Rolling…</p>
          </div>
        </div>
      ) : (
        <div className="check-actions-row is-forced">
          <div className="roll-cta">
            <span className="die-box" aria-hidden="true">
              <Die20 />
            </span>
            <button
              type="button"
              className="btn primary roll-btn"
              data-testid="instant-check-roll"
              aria-label="Roll"
              disabled={!canResolve}
              onClick={onRoll}
            >
              <span>Roll</span>
              <small aria-hidden="true">{p.rollSubline}</small>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export interface SlimCheckBarProps {
  visible: boolean;
  compact: boolean;
  check: PublicCheckView | null;
  running: boolean;
  phaseLabel: string | null;
  canCancel: boolean;
  canResolve: boolean;
  onRoll: () => void;
  onBackOff: () => void;
  onCancel: () => void;
}

export function SlimCheckBar({
  visible,
  compact,
  check,
  running,
  phaseLabel,
  canCancel,
  canResolve,
  onRoll,
  onBackOff,
  onCancel,
}: SlimCheckBarProps) {
  if (!visible || (!check && !running)) return null;
  const backOffAllowed = check ? pendingCheckBackOffAllowed(check) : false;
  const tierLabel = check?.tier ? check.tier[0]?.toUpperCase() + check.tier.slice(1) : "Check";
  const percent = check ? Math.round(check.percent.success) : 0;
  return (
    <div
      className={`slim-check-bar${compact && !running ? " is-compact" : ""}`}
      data-testid="slim-check-bar"
      data-compact={compact && !running ? "true" : "false"}
      role="region"
      aria-label="Check controls"
    >
      <div className="slim-check-text">
        <strong>{running ? (phaseLabel ?? "Rolling…") : `Roll waiting · ${tierLabel} · ${percent}%`}</strong>
        <span>{running ? "" : check?.stake}</span>
      </div>
      <div className="slim-check-actions">
        {running ? (
          canCancel ? (
            <button
              type="button"
              className="btn secondary"
              data-testid="slim-check-cancel"
              onClick={onCancel}
            >
              Cancel
            </button>
          ) : null
        ) : (
          <>
            {backOffAllowed ? (
              <button
                type="button"
                className="btn secondary"
                data-testid="slim-check-back-off"
                disabled={!canResolve}
                onClick={onBackOff}
              >
                Back off
              </button>
            ) : null}
            <button
              type="button"
              className="btn primary"
              data-testid="slim-check-roll"
              disabled={!canResolve}
              onClick={onRoll}
            >
              Roll
            </button>
          </>
        )}
      </div>
    </div>
  );
}
