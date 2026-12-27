import type { OpeningJobView } from "../api.ts";
import { rollLineText, waitingDisplay } from "../pure.ts";

export function WaitingDetails({
  elapsedMs,
  narratorLabel,
  testIdPrefix,
  canCancel = true,
  phase = null,
  status = "running",
  cancelBlocked = null,
  roll = null,
}: {
  elapsedMs: number;
  narratorLabel: string | null;
  testIdPrefix: string;
  canCancel?: boolean;
  phase?: string | null;
  status?: string | null;
  cancelBlocked?: string | null;
  roll?: OpeningJobView["roll"] | null;
}) {
  const waiting = waitingDisplay(elapsedMs, narratorLabel, canCancel, { phase, status });
  const jobPhase = phase ?? (status === "committing" ? "finishing" : "writing");
  return (
    <>
      <p className="tavola-label status-phase" data-testid={`${testIdPrefix}-phase`} data-phase={jobPhase}>
        {waiting.phaseLabel}
      </p>
      {roll ? (
        <p data-testid="job-roll" className="job-roll-line">
          {rollLineText({
            tier: roll.tier,
            baseTier: roll.baseTier,
            edge: roll.edge ?? null,
            dice: roll.dice,
            total: roll.total,
            band: roll.band,
          })}
        </p>
      ) : null}
      <p className="status-time-line">
        Elapsed time: <span data-testid={`${testIdPrefix}-elapsed`}>{waiting.elapsedText}</span>
      </p>
      {waiting.narratorLabel ? (
        <p data-testid={`${testIdPrefix}-narrator`} className="status-hint">
          Narrator: {waiting.narratorLabel}
        </p>
      ) : null}
      {waiting.hint ? (
        <p className="status-hint" data-testid={`${testIdPrefix}-waiting-hint`}>
          {waiting.hint}
        </p>
      ) : null}
      {cancelBlocked ? (
        <p className="status-hint" data-testid={`${testIdPrefix}-cancel-blocked`}>
          {cancelBlocked}
        </p>
      ) : null}
    </>
  );
}
