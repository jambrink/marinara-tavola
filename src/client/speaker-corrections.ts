import {
  reduceSpeakerCorrectionResponse,
  speakerCorrectionFailed,
  speakerCorrectionSucceeded,
  type SpeakerCorrectionState,
  type SpeakerLabelsResponse,
} from "./pure.ts";

export type SpeakerCorrectionSettlement =
  { kind: "response"; response: SpeakerLabelsResponse } | { kind: "error"; message: string };

// Handlers the settlement logic needs from the view layer. The hook wires
// React state updaters; tests wire plain mutable holders around the same
// functions.
export interface SpeakerCorrectionSettlementHandlers {
  // True when the settlement still names the displayed campaign and Turn.
  isCurrent: (campaignId: string, turnId: string) => boolean;
  // Applies the targeted quote row of a successful response to the displayed
  // view through reduceSpeakerCorrectionResponse.
  applyView: (response: SpeakerLabelsResponse, q: number) => void;
  setCorrection: (updater: (previous: SpeakerCorrectionState) => SpeakerCorrectionState) => void;
  announce: (message: string) => void;
}

// One shared settlement path for the hook and tests. Turn identity and Off are
// guarded here. A successful response applies only its targeted quote row
// through reduceSpeakerCorrectionResponse, so an older whole-view response
// that arrives after a newer one cannot revert another quote's newer label.
export function handleSpeakerCorrectionSettlement(
  handlers: SpeakerCorrectionSettlementHandlers,
  campaignId: string,
  turnId: string,
  q: number,
  settlement: SpeakerCorrectionSettlement,
): void {
  if (!handlers.isCurrent(campaignId, turnId)) return;
  if (settlement.kind === "error") {
    // The old label stays; the error is local to the targeted quote.
    handlers.setCorrection((previous) => speakerCorrectionFailed(previous, q, settlement.message));
    return;
  }
  const response = settlement.response;
  if (response.turnId !== turnId) return;
  if (response.labels.status === "off") {
    // Off means the correction was not saved. Keep the old label and show no
    // success update.
    handlers.setCorrection((previous) =>
      speakerCorrectionFailed(previous, q, "Speaker labels are off. The label was not saved."),
    );
    return;
  }
  handlers.applyView(response, q);
  handlers.setCorrection((previous) => speakerCorrectionSucceeded(previous, q));
  // An explicit correction announces politely; late labels never do.
  handlers.announce("Speaker label updated.");
}

export interface SpeakerCorrectionCoordinatorOptions {
  // Sends one correction PATCH. Makes no model call.
  send: (
    campaignId: string,
    turnId: string,
    q: number,
    speaker: string,
    signal: AbortSignal,
  ) => Promise<SpeakerLabelsResponse>;
  // Called once per settled request with its own quote number. Aborted
  // requests never settle. The caller keeps its own stale-Turn guards.
  onSettled: (campaignId: string, turnId: string, q: number, settlement: SpeakerCorrectionSettlement) => void;
  toMessage: (error: unknown) => string;
}

// Per-quote in-flight correction tracker. Different quotes save concurrently
// and merge on the server, so a correction for one quote is never silently
// discarded because another quote is still saving. The same quote ignores a
// second correction while its own request is in flight. Only the targeted
// quote waits.
export class SpeakerCorrectionCoordinator {
  private readonly send: SpeakerCorrectionCoordinatorOptions["send"];
  private readonly onSettled: SpeakerCorrectionCoordinatorOptions["onSettled"];
  private readonly toMessage: SpeakerCorrectionCoordinatorOptions["toMessage"];
  private readonly inFlight = new Map<number, AbortController>();

  constructor(options: SpeakerCorrectionCoordinatorOptions) {
    this.send = options.send;
    this.onSettled = options.onSettled;
    this.toMessage = options.toMessage;
  }

  // Starts one correction. Returns false when this quote already has an
  // in-flight request, so a double activation cannot duplicate the write.
  correct(campaignId: string, turnId: string, q: number, speaker: string): boolean {
    if (this.inFlight.has(q)) return false;
    const controller = new AbortController();
    this.inFlight.set(q, controller);
    void this.send(campaignId, turnId, q, speaker, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        this.inFlight.delete(q);
        this.onSettled(campaignId, turnId, q, { kind: "response", response });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        this.inFlight.delete(q);
        this.onSettled(campaignId, turnId, q, { kind: "error", message: this.toMessage(error) });
      });
    return true;
  }

  isSaving(q: number): boolean {
    return this.inFlight.has(q);
  }

  // Aborts every in-flight correction, for example on a Turn change or
  // teardown. Aborted requests never settle.
  abortAll(): void {
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
  }
}
