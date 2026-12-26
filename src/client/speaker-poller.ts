import {
  SPEAKER_POLL_INTERVAL_MS,
  SPEAKER_POLL_WINDOW_MS,
  speakerPollContinues,
  type PublicSpeakerLabelView,
} from "./pure.ts";

export interface SpeakerLabelsStatusResponse {
  turnId: string;
  labels: PublicSpeakerLabelView;
}

export interface SpeakerPollerOptions {
  // One status read. Every read is a GET; the poller never starts model work.
  getStatus: (signal: AbortSignal) => Promise<SpeakerLabelsStatusResponse>;
  // Applies a status response. The caller keeps its own stale-Turn guards.
  onResponse: (response: SpeakerLabelsStatusResponse) => void;
  // Enters the recovery state: the bounded window elapsed or a status read
  // failed. The caller offers Check again from here.
  onRecovery: () => void;
  intervalMs?: number;
  windowMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

// Narrowly scoped status poller for speaker labels. It reads status on a
// one-second interval inside a bounded window and holds an independent
// deadline timer, so a status read that never resolves cannot stretch the
// poll past the window: the deadline aborts the active read and enters the
// recovery state. A rejected status read enters the same recovery state, so
// a pending view never stays without a recovery action. Timers and the clock
// are injectable so tests drive real deferred and rejected reads across the
// boundary with a fake clock.
export class SpeakerPoller {
  private readonly getStatus: SpeakerPollerOptions["getStatus"];
  private readonly onResponse: SpeakerPollerOptions["onResponse"];
  private readonly onRecovery: SpeakerPollerOptions["onRecovery"];
  private readonly intervalMs: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private timer: unknown = null;
  private deadlineTimer: unknown = null;
  private controller: AbortController | null = null;
  private startedAtMs = 0;

  constructor(options: SpeakerPollerOptions) {
    this.getStatus = options.getStatus;
    this.onResponse = options.onResponse;
    this.onRecovery = options.onRecovery;
    this.intervalMs = options.intervalMs ?? SPEAKER_POLL_INTERVAL_MS;
    this.windowMs = options.windowMs ?? SPEAKER_POLL_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]));
  }

  // Starts a fresh bounded window. Any previous timers and reads stop first.
  start(): void {
    this.stop();
    this.startedAtMs = this.now();
    // The independent deadline fires even while a status read never
    // resolves, because no tick needs to run for it to fire.
    this.deadlineTimer = this.setTimer(() => {
      this.deadlineTimer = null;
      this.enterRecovery();
    }, this.windowMs);
    this.scheduleTick(this.intervalMs);
  }

  // Stops all timers and aborts any active status read.
  stop(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.deadlineTimer !== null) {
      this.clearTimer(this.deadlineTimer);
      this.deadlineTimer = null;
    }
    if (this.controller !== null) {
      this.controller.abort();
      this.controller = null;
    }
  }

  private enterRecovery(): void {
    this.stop();
    this.onRecovery();
  }

  private scheduleTick(delayMs: number): void {
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (this.now() - this.startedAtMs >= this.windowMs) {
      this.enterRecovery();
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    try {
      const response = await this.getStatus(controller.signal);
      if (controller.signal.aborted) return;
      this.controller = null;
      this.onResponse(response);
      if (!speakerPollContinues(response.labels.status)) {
        this.stop();
        return;
      }
      this.scheduleTick(this.intervalMs);
    } catch {
      if (controller.signal.aborted) return;
      this.controller = null;
      // A failed status read enters the same recovery state as the deadline.
      this.enterRecovery();
    }
  }
}
