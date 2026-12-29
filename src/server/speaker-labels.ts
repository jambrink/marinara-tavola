import {
  mergeTurnSpeaker,
  speakerPartsEqual,
  type SpeakerAnnotationData,
  type SpeakerFailureCode,
} from "../core/annotations.ts";
import { canonicalJsonLength } from "../core/canonical.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { FAILURE_CODES, ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import { isPositiveInteger, type ValidationIssue } from "../core/issues.ts";
import { NPC_ID_PATTERN, SPEAKER_LABEL_LIMITS, TURN_ANNOTATION_LIMITS } from "../core/limits.ts";
import type { Progress } from "../core/progress.ts";
import {
  buildSpeakerCandidates,
  fitSpeakerMessages,
  parseSpeakerResponse,
  scanQuoteSpans,
  speakerRowsCoverSpans,
  type QuoteSpan,
  type SpeakerCandidate,
} from "../core/speaker-labels.ts";
import type { TurnDocument } from "../core/turn.ts";
import { GenerationError, generateText } from "./generator.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityLanguageModelHost,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import {
  bodyTooLarge,
  invalidInput,
  issue,
  jsonByteLength,
  plainBodyValidator,
  unsupportedCampaign,
  type RouteResult,
} from "./http.ts";
import { resolveSpeakerLabelsModel } from "./model-resolve.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";
import { maskSpeakerQuotes, type PublicSpeakerLabelView } from "./views.ts";

// Speaker labels server engine. One in-flight slot per campaign runs the label
// call outside the campaign queue and the Turn-admission lock; only the short
// storage write holds the queue. GET status never starts model work. POST
// ensure is idempotent and deduplicates to one call per Turn; a busy slot on a
// different Turn returns idle with busy and never queues. PATCH correction
// edits one stored ready quote under the queue with no model call. Off,
// connection changes, and dispose abort in-flight work and discard late
// results. Only deterministic invalid_response and prompt_capacity failures
// persist in Progress; provider, timeout, unavailable, busy, unsupported
// quotes, and annotation-full outcomes stay in bounded in-memory state.

export const SPEAKER_BODY_MAX_BYTES = 4 * 1024;

const ENSURE_BODY_KEYS = ["retry"] as const;
const CORRECTION_BODY_KEYS = ["q", "speaker"] as const;
const CAS_ATTEMPTS_MAX = 3;
const CORRECTION_SPEAKER_MAX_UTF16 = 40;

export interface SpeakerLabelsHost {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  nowIso: () => string;
  // Loads the campaign for a read or write and runs first-touch recovery.
  // Returns a ready route result to send instead when the campaign cannot
  // serve the request.
  loadCampaign: (
    campaignId: string,
  ) => Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }>;
  // Model call timeout in milliseconds. Injectable so tests can exercise the
  // timeout path without waiting; production uses the design's 25 seconds,
  // which leaves room for the terminal storage write inside the client's
  // 30-second poll window.
  modelTimeoutMs?: number;
}

interface SlotEntry {
  turnId: string;
  connectionId: string;
  controller: AbortController;
}

type TransientReason = "transient" | "annotations_full";

interface TransientEntry {
  reason: TransientReason;
}

type ParamsRead = { ok: true; campaignId: string; turnId: string } | { ok: false; issues: ValidationIssue[] };

function validateParams(campaignId: unknown, turnId: unknown): ParamsRead {
  const issues: ValidationIssue[] = [];
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
    issues.push(issue("id", "id.invalid"));
  }
  if (!isValidTurnId(turnId)) issues.push(issue("turnId", "turnId.invalid"));
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, campaignId: campaignId as string, turnId: turnId as string };
}

function notFoundResult(): RouteResult {
  return {
    status: 404,
    body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." },
  };
}

function conflictResult(message: string): RouteResult {
  return { status: 409, body: { error: ROUTE_ERROR_CODES.conflict, message } };
}

function annotationsFullResult(): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.annotationsFull,
      message:
        "There is no room for more notes and speaker labels on this campaign. Delete an old note to make space.",
    },
  };
}

function offView(): PublicSpeakerLabelView {
  return { status: "off", quotes: [], reason: null, failureCode: null, retryAvailable: false, busy: false };
}

function idleView(retryAvailable: boolean, busy: boolean): PublicSpeakerLabelView {
  return { status: "idle", quotes: [], reason: null, failureCode: null, retryAvailable, busy };
}

function pendingView(): PublicSpeakerLabelView {
  return {
    status: "pending",
    quotes: [],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
}

function unsupportedQuotesView(): PublicSpeakerLabelView {
  // Unsupported quote layout is a deterministic property of the immutable
  // prose, derived on every read with no model call and no stored row. Retry
  // cannot help, so it is never offered.
  return {
    status: "idle",
    quotes: [],
    reason: "unsupported_quotes",
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
}

function derivedEmptyReadyView(): PublicSpeakerLabelView {
  // Zero quotes derive ready with no labels: no model call and no speaker
  // write ever happen for this Turn, and any feedback part stays untouched.
  return { status: "ready", quotes: [], reason: null, failureCode: null, retryAvailable: false, busy: false };
}

function annotationsFullView(): PublicSpeakerLabelView {
  // The shared annotation collection is already at or over its canonical cap,
  // so no new generated part can fit. This outcome stays in bounded memory
  // and is never persisted; a later display after the player deletes or
  // shrinks notes can ensure again.
  return {
    status: "failed",
    quotes: [],
    reason: "annotations_full",
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
}

type TargetRead =
  | { ok: true; progress: Progress; progressRecord: CapabilityDocumentRecord; turn: TurnDocument }
  | { ok: false; result: RouteResult };

// The target Turn must be indexed, loadable, and owned by the campaign. There
// is no head guard: an immutable Turn off the active path can be labelled.
async function readTargetTurn(
  host: SpeakerLabelsHost,
  campaignId: string,
  turnId: string,
): Promise<TargetRead> {
  const progressRead = await host.store.readProgress(campaignId);
  if (!progressRead.ok) return { ok: false, result: unsupportedCampaign(progressRead.reason) };
  if (!progressRead.progress || !progressRead.record) {
    return { ok: false, result: notFoundResult() };
  }
  const node = progressRead.progress.nodes.find((entry) => entry.turnId === turnId);
  if (!node) return { ok: false, result: notFoundResult() };
  const turnRead = await host.store.readTurn(turnId);
  if (!turnRead.ok) {
    if (turnRead.reason === "not_found") return { ok: false, result: notFoundResult() };
    return { ok: false, result: unsupportedCampaign(turnRead.reason) };
  }
  if (turnRead.turn.campaignId !== campaignId) {
    return { ok: false, result: notFoundResult() };
  }
  return {
    ok: true,
    progress: progressRead.progress,
    progressRecord: progressRead.record,
    turn: turnRead.turn,
  };
}

type EnsurePrecheck =
  | { kind: "respond"; result: RouteResult }
  | {
      kind: "start";
      campaignId: string;
      turnId: string;
      connectionId: string;
      controller: AbortController;
      turn: TurnDocument;
      spans: QuoteSpan[];
      candidates: SpeakerCandidate[];
    };

export class SpeakerLabelsModule {
  private readonly host: SpeakerLabelsHost;
  // One in-flight slot per campaign. Claimed synchronously inside the campaign
  // queue task so concurrent ensures dedupe deterministically to one call.
  private readonly slots = new Map<string, SlotEntry>();
  // Bounded in-memory per-Turn view state for outcomes that never persist,
  // capped per campaign and across campaigns.
  private readonly transient = new Map<string, Map<string, TransientEntry>>();

  constructor(host: SpeakerLabelsHost) {
    this.host = host;
  }

  private transientFor(campaignId: string): Map<string, TransientEntry> {
    let map = this.transient.get(campaignId);
    if (map !== undefined) {
      // Refresh insertion order so the bound evicts the least recently used campaign.
      this.transient.delete(campaignId);
      this.transient.set(campaignId, map);
      return map;
    }
    map = new Map();
    this.transient.set(campaignId, map);
    // Evict the oldest campaign's whole inner map above the bound. Transient
    // entries never persist, so an evicted campaign reads exactly as it would
    // after a process restart.
    while (this.transient.size > SPEAKER_LABEL_LIMITS.transientCampaignsMax) {
      const oldest = this.transient.keys().next().value;
      if (oldest === undefined) break;
      this.transient.delete(oldest);
    }
    return map;
  }

  private recordTransient(campaignId: string, turnId: string, reason: TransientReason): void {
    const map = this.transientFor(campaignId);
    // Refresh insertion order so the bounded eviction drops the oldest entry.
    map.delete(turnId);
    map.set(turnId, { reason });
    while (map.size > SPEAKER_LABEL_LIMITS.transientEntriesMaxPerCampaign) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private clearTransient(campaignId: string, turnId: string): void {
    this.transient.get(campaignId)?.delete(turnId);
  }

  // A stale annotations_full transient clears as soon as a read observes that
  // a speaker write would fit again. Freeing note space must let an ordinary
  // ensure or status read expose the stored failure's explicit Retry, or start
  // work when no persisted failure exists, instead of dead-ending on the old
  // in-memory outcome. The prospective part mirrors the storeResult write fit
  // check and uses the longest possible speaker token for every quote row, so
  // the transient never clears while a real write would still be refused.
  private clearStaleAnnotationsFull(
    campaignId: string,
    turnId: string,
    turn: TurnDocument,
    progress: Progress,
  ): void {
    const entry = this.transient.get(campaignId)?.get(turnId);
    if (entry === undefined || entry.reason !== "annotations_full") return;
    const scan = scanQuoteSpans(turn.response.prose);
    if (!scan.ok || scan.spans.length === 0) return;
    const prospective: SpeakerAnnotationData = {
      status: "ready",
      quotes: scan.spans.map((_span, index) => ({
        q: index + 1,
        speaker: "npc:999999",
        origin: "model",
      })),
      failureCode: null,
      updatedAt: this.host.nowIso(),
    };
    const nextAnnotations = mergeTurnSpeaker(progress.turnAnnotations, turnId, prospective);
    const length = canonicalJsonLength(nextAnnotations);
    const fits =
      length !== null &&
      length <= TURN_ANNOTATION_LIMITS.charactersMax &&
      nextAnnotations.length <= progress.nodes.length;
    if (!fits) return;
    this.clearTransient(campaignId, turnId);
  }

  private releaseSlot(campaignId: string, controller: AbortController): void {
    // Guard slot identity so an old attempt never deletes a newer slot.
    const slot = this.slots.get(campaignId);
    if (slot !== undefined && slot.controller === controller) this.slots.delete(campaignId);
  }

  // Derives the public view from stored data, the pure scan, and in-memory
  // state. Never starts model work and never writes.
  private viewFor(
    campaignId: string,
    campaign: Campaign,
    turn: TurnDocument,
    progress: Progress,
  ): PublicSpeakerLabelView {
    if (campaign.speakerConnectionId === null) return offView();
    const scan = scanQuoteSpans(turn.response.prose);
    if (!scan.ok) return unsupportedQuotesView();
    if (scan.spans.length === 0) return derivedEmptyReadyView();
    const stored = progress.turnAnnotations.find((entry) => entry.turnId === turn.id)?.speaker;
    if (
      stored !== undefined &&
      stored.status === "ready" &&
      speakerRowsCoverSpans(stored.quotes, scan.spans.length)
    ) {
      // Valid stored ready labels stay immediate.
      return {
        status: "ready",
        quotes: maskSpeakerQuotes(turn, stored.quotes),
        reason: null,
        failureCode: null,
        retryAvailable: false,
        busy: false,
      };
    }
    const slot = this.slots.get(campaignId);
    // An active same-Turn attempt reports pending before stored failure or
    // stale-ready handling, so bounded polling keeps waiting for it instead
    // of stopping early on the old stored state.
    if (slot !== undefined && slot.turnId === turn.id) return pendingView();
    const transient = this.transientFor(campaignId).get(turn.id);
    if (transient !== undefined && transient.reason === "annotations_full") {
      // The last attempt could not fit the shared annotation bound, so this
      // view wins over any stored failure: status must not re-offer a Retry
      // that cannot succeed until the player frees space.
      return annotationsFullView();
    }
    if (stored !== undefined) {
      if (stored.status === "failed") {
        return {
          status: "failed",
          quotes: [],
          reason: null,
          failureCode: stored.failureCode,
          retryAvailable: true,
          busy: false,
        };
      }
      // A stored ready part that no longer covers the current scanner degrades
      // to plain prose. Scanner changes require a save-version bump, so this
      // is defensive only; the stored row is never rewritten on read.
      return idleView(true, false);
    }
    if (slot !== undefined) {
      // A different Turn holds the slot: idle with busy, never queued.
      return idleView(false, true);
    }
    if (transient !== undefined) {
      return {
        status: "failed",
        quotes: [],
        reason: transient.reason,
        failureCode: null,
        // A transient provider or timeout outcome can recover on a later
        // display, so Retry stays available.
        retryAvailable: true,
        busy: false,
      };
    }
    return idleView(true, false);
  }

  private labelsResult(turnId: string, labels: PublicSpeakerLabelView): RouteResult {
    return { status: 200, body: { turnId, labels } };
  }

  // GET status. Never starts model work.
  async status(campaignId: unknown, turnId: unknown): Promise<RouteResult> {
    const params = validateParams(campaignId, turnId);
    if (!params.ok) return invalidInput(params.issues);
    return this.host.queue.run(params.campaignId, async () => {
      const loaded = await this.host.loadCampaign(params.campaignId);
      if (!loaded.ok) return loaded.result;
      const target = await readTargetTurn(this.host, params.campaignId, params.turnId);
      if (!target.ok) return target.result;
      this.clearStaleAnnotationsFull(params.campaignId, params.turnId, target.turn, target.progress);
      return this.labelsResult(
        params.turnId,
        this.viewFor(params.campaignId, loaded.campaign, target.turn, target.progress),
      );
    });
  }

  // Runs inside the campaign queue. Reads are cheap; the slot claim happens
  // synchronously here so a concurrent ensure in the same campaign sees it.
  private async precheckEnsure(campaignId: string, turnId: string, retry: boolean): Promise<EnsurePrecheck> {
    const loaded = await this.host.loadCampaign(campaignId);
    if (!loaded.ok) return { kind: "respond", result: loaded.result };
    const campaign = loaded.campaign;
    if (campaign.speakerConnectionId === null) {
      return { kind: "respond", result: this.labelsResult(turnId, offView()) };
    }
    const connectionId = campaign.speakerConnectionId;
    const target = await readTargetTurn(this.host, campaignId, turnId);
    if (!target.ok) return { kind: "respond", result: target.result };
    this.clearStaleAnnotationsFull(campaignId, turnId, target.turn, target.progress);
    const scan = scanQuoteSpans(target.turn.response.prose);
    if (!scan.ok) {
      return { kind: "respond", result: this.labelsResult(turnId, unsupportedQuotesView()) };
    }
    if (scan.spans.length === 0) {
      return { kind: "respond", result: this.labelsResult(turnId, derivedEmptyReadyView()) };
    }
    const stored = target.progress.turnAnnotations.find((entry) => entry.turnId === turnId)?.speaker;
    if (
      stored !== undefined &&
      stored.status === "ready" &&
      speakerRowsCoverSpans(stored.quotes, scan.spans.length)
    ) {
      // Idempotent ensure: stored ready labels return with no model call.
      return {
        kind: "respond",
        result: this.labelsResult(turnId, this.viewFor(campaignId, campaign, target.turn, target.progress)),
      };
    }
    const slot = this.slots.get(campaignId);
    // An active same-Turn attempt reports pending before stored failure
    // handling, so a plain ensure during a retry keeps polling instead of
    // stopping early on the old stored failure.
    if (slot !== undefined && slot.turnId === turnId) {
      return { kind: "respond", result: this.labelsResult(turnId, pendingView()) };
    }
    if (stored !== undefined && stored.status === "failed" && !retry) {
      // A persisted deterministic failure is not retried on reload or
      // display; only an explicit retry starts a new attempt.
      return {
        kind: "respond",
        result: this.labelsResult(turnId, this.viewFor(campaignId, campaign, target.turn, target.progress)),
      };
    }
    // A stale ready part or an explicit retry proceeds to a fresh attempt;
    // the storage write re-verifies coverage before replacing the part.
    if (slot !== undefined) {
      // Busy on another Turn: skip without queueing. A later display can try
      // again; there is no waiting queue.
      return { kind: "respond", result: this.labelsResult(turnId, idleView(false, true)) };
    }
    // Avoid paid work when the shared annotation collection is already at or
    // over its canonical cap: no new generated part can fit, so return the
    // in-memory annotations_full view without claiming a slot or calling a
    // model. Nothing persists; a later display after the player deletes or
    // shrinks notes can ensure again. Valid stored ready labels returned
    // above stay readable.
    const existingLength = canonicalJsonLength(target.progress.turnAnnotations);
    if (existingLength === null || existingLength >= TURN_ANNOTATION_LIMITS.charactersMax) {
      this.recordTransient(campaignId, turnId, "annotations_full");
      return { kind: "respond", result: this.labelsResult(turnId, annotationsFullView()) };
    }
    const controller = new AbortController();
    this.slots.set(campaignId, { turnId, connectionId, controller });
    this.clearTransient(campaignId, turnId);
    const candidates = buildSpeakerCandidates(target.turn.stateAfter, target.turn.response.prose, scan.spans);
    return {
      kind: "start",
      campaignId,
      turnId,
      connectionId,
      controller,
      turn: target.turn,
      spans: scan.spans,
      candidates,
    };
  }

  // POST ensure. Idempotent; returns the current view. A fresh attempt is
  // claimed under the queue and then runs outside it; this handler never
  // awaits the model call.
  async ensure(campaignId: unknown, turnId: unknown, body: unknown): Promise<RouteResult> {
    const params = validateParams(campaignId, turnId);
    if (!params.ok) return invalidInput(params.issues);
    if (jsonByteLength(body) > SPEAKER_BODY_MAX_BYTES) return bodyTooLarge();
    const checked = plainBodyValidator(body, ENSURE_BODY_KEYS);
    if (!checked.ok) return invalidInput(checked.issues);
    const issues = checked.issues;
    let retry = false;
    if (Object.prototype.hasOwnProperty.call(checked.body, "retry")) {
      if (typeof checked.body.retry !== "boolean") {
        issues.push(issue("retry", "retry.invalid"));
      } else {
        retry = checked.body.retry;
      }
    }
    if (issues.length > 0) return invalidInput(issues);
    const pre = await this.host.queue.run(params.campaignId, () =>
      this.precheckEnsure(params.campaignId, params.turnId, retry),
    );
    if (pre.kind === "respond") return pre.result;
    // The slot is already claimed. The attempt runs outside the campaign
    // queue; this response returns immediately with the pending view.
    void this.runAttempt(
      pre.campaignId,
      pre.turnId,
      pre.connectionId,
      pre.controller,
      pre.turn,
      pre.spans,
      pre.candidates,
    ).catch(() => {
      // An unexpected internal failure degrades to a transient in-memory
      // outcome; the slot was already released by the attempt's finally.
      this.recordTransient(pre.campaignId, pre.turnId, "transient");
      try {
        this.host.logger.warn(
          "Tavola speaker labels attempt failed unexpectedly for campaign %s",
          pre.campaignId,
        );
      } catch {
        // Ignore.
      }
    });
    return this.labelsResult(pre.turnId, pendingView());
  }

  // Fire-and-forget ensure for the post-commit hook. Publication never awaits
  // labels and the admission queue is never held by this path.
  scheduleEnsure(campaignId: string, turnId: string): void {
    void this.ensure(campaignId, turnId, { retry: false }).catch(() => {
      try {
        this.host.logger.warn("Tavola speaker labels ensure failed for campaign %s", campaignId);
      } catch {
        // Ignore.
      }
    });
  }

  // One model attempt with no automatic repair. Never throws: every outcome is
  // recorded as a stored part, a bounded transient entry, or a silent discard.
  private async runAttempt(
    campaignId: string,
    turnId: string,
    connectionId: string,
    controller: AbortController,
    turn: TurnDocument,
    spans: QuoteSpan[],
    candidates: SpeakerCandidate[],
  ): Promise<void> {
    const timeoutMs = this.host.modelTimeoutMs ?? SPEAKER_LABEL_LIMITS.modelTimeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([controller.signal, timeoutSignal]);
    try {
      const resolution = await resolveSpeakerLabelsModel(
        this.host.languageModels,
        this.host.logger,
        connectionId,
        `campaign ${campaignId}`,
      );
      if (resolution.status === "off") return;
      if (resolution.status === "unavailable") {
        this.recordTransient(campaignId, turnId, "transient");
        return;
      }
      const model = resolution.model;
      const fit = fitSpeakerMessages(model, {
        prose: turn.response.prose,
        spans,
        candidates,
      });
      if (!fit.ok) {
        // The local deterministic budget refused before any provider call.
        await this.persistFailure(campaignId, turnId, connectionId, controller, "prompt_capacity");
        return;
      }
      let content: string;
      try {
        const outcome = await generateText({
          model,
          signal,
          outputTokenCap: SPEAKER_LABEL_LIMITS.outputTokenCap,
          buildMessages: () => fit.messages,
          promptTokenBudget: fit.budget,
          promptCuts: fit.cuts,
        });
        content = outcome.content;
      } catch (error) {
        if (error instanceof GenerationError) {
          if (error.code === FAILURE_CODES.cancelled) {
            // Off, connection change, or dispose aborts the caller's
            // controller and discards silently; a timeout is transient.
            if (controller.signal.aborted) return;
            this.recordTransient(campaignId, turnId, "transient");
            return;
          }
          if (error.code === FAILURE_CODES.capacity && error.stage === "fit") {
            // The host fitContext gate refused before any provider call: the
            // same deterministic category as the local fit failure, stored as
            // prompt_capacity rather than the generator's capacity code.
            await this.persistFailure(campaignId, turnId, connectionId, controller, "prompt_capacity");
            return;
          }
          // Provider errors, declines, and output-capacity finish reasons stay
          // in memory so a later display can recover without a durable Retry.
          this.recordTransient(campaignId, turnId, "transient");
          return;
        }
        this.recordTransient(campaignId, turnId, "transient");
        return;
      }
      if (controller.signal.aborted) return;
      const parsed = parseSpeakerResponse(
        content,
        candidates.map((candidate) => candidate.id),
        spans.length,
      );
      if (!parsed.ok) {
        await this.persistFailure(campaignId, turnId, connectionId, controller, "invalid_response");
        return;
      }
      const speaker: SpeakerAnnotationData = {
        status: "ready",
        quotes: parsed.rows.map((row) => ({ q: row.q, speaker: row.speaker, origin: "model" })),
        failureCode: null,
        updatedAt: this.host.nowIso(),
      };
      await this.storeResult(campaignId, turnId, connectionId, controller, speaker);
    } finally {
      this.releaseSlot(campaignId, controller);
    }
  }

  private async persistFailure(
    campaignId: string,
    turnId: string,
    connectionId: string,
    controller: AbortController,
    failureCode: SpeakerFailureCode,
  ): Promise<void> {
    if (controller.signal.aborted) return;
    const speaker: SpeakerAnnotationData = {
      status: "failed",
      quotes: [],
      failureCode,
      updatedAt: this.host.nowIso(),
    };
    await this.storeResult(campaignId, turnId, connectionId, controller, speaker);
  }

  // Storage runs under the campaign queue, after the outside-queue model call.
  // It re-reads the latest Campaign and Progress, requires the same non-null
  // speaker connection and ready lifecycle, an indexed loadable Turn, a fresh
  // scanner recomputation with exact q coverage, and NPC membership against
  // stateAfter. Only the speaker part merges; feedback stays byte-for-byte.
  // Bounded document-CAS retries re-apply the already computed part and never
  // repeat the model call. Off or a connection change discards late results.
  private async storeResult(
    campaignId: string,
    turnId: string,
    connectionId: string,
    controller: AbortController,
    speaker: SpeakerAnnotationData,
  ): Promise<void> {
    if (controller.signal.aborted) return;
    const outcome = await this.host.queue.run(campaignId, async () => {
      // Re-check the abort signal as the first step inside the queued task:
      // the attempt may have been aborted (Off, connection change, dispose)
      // while this task waited behind other queue work, after the check
      // above and before this task ran.
      if (controller.signal.aborted) return "discard";
      const campaignRead = await this.host.store.readCampaignRecord(campaignId);
      if (!campaignRead.ok) return "discard";
      const campaign = campaignRead.campaign;
      if (campaign.lifecycle !== "ready") return "discard";
      if (campaign.speakerConnectionId !== connectionId) return "discard";
      const turnRead = await this.host.store.readTurn(turnId);
      if (!turnRead.ok || turnRead.turn.campaignId !== campaignId) return "discard";
      const turn = turnRead.turn;
      const scan = scanQuoteSpans(turn.response.prose);
      if (!scan.ok) return "discard";
      if (speaker.status === "ready") {
        if (!speakerRowsCoverSpans(speaker.quotes, scan.spans.length)) return "discard";
        const npcIds = new Set(turn.stateAfter.npcs.map((npc) => npc.id));
        const npcsValid = speaker.quotes.every(
          (row) => !row.speaker.startsWith("npc:") || npcIds.has(row.speaker),
        );
        if (!npcsValid) return "discard";
      }
      for (let attempt = 0; attempt < CAS_ATTEMPTS_MAX; attempt += 1) {
        const progressRead = await this.host.store.readProgress(campaignId);
        if (!progressRead.ok) return "discard";
        if (!progressRead.progress || !progressRead.record) return "discard";
        const progress = progressRead.progress;
        if (!progress.nodes.some((node) => node.turnId === turnId)) return "discard";
        const nextAnnotations = mergeTurnSpeaker(progress.turnAnnotations, turnId, speaker);
        const length = canonicalJsonLength(nextAnnotations);
        if (
          length === null ||
          length > TURN_ANNOTATION_LIMITS.charactersMax ||
          nextAnnotations.length > progress.nodes.length
        ) {
          // No silent eviction: the optional write is skipped and prior labels
          // and feedback remain untouched.
          return "annotations_full";
        }
        let saved: CapabilityDocumentRecord | null = null;
        try {
          saved = await this.host.store.updateProgress(
            { ...progress, turnAnnotations: nextAnnotations },
            progressRead.record.revision,
            this.host.nowIso(),
          );
        } catch {
          // The write may have landed before the throw. Re-read and recognize
          // a landed identical part so a retry never duplicates work.
          const reread = await this.host.store.readProgress(campaignId);
          if (reread.ok && reread.progress) {
            const landed = reread.progress.turnAnnotations.find((entry) => entry.turnId === turnId)?.speaker;
            if (landed !== undefined && speakerPartsEqual(landed, speaker)) return "stored";
          }
          // Unconfirmed results never render ready.
          return "unconfirmed";
        }
        if (saved) return "stored";
        // Document CAS miss: loop with a fresh read and re-merge only the
        // speaker part. The model call is never repeated.
      }
      return "unconfirmed";
    });
    if (outcome === "stored") {
      this.clearTransient(campaignId, turnId);
    } else if (outcome === "annotations_full") {
      this.recordTransient(campaignId, turnId, "annotations_full");
    } else if (outcome === "unconfirmed") {
      this.recordTransient(campaignId, turnId, "transient");
    }
    // "discard" leaves no trace: Off, a connection change, or missing data
    // discards the late result.
  }

  // PATCH correction. Works only on stored ready labels, makes no model call,
  // and edits no Turn or world state. Each CAS retry re-reads fresh rows and
  // re-applies only the targeted q edit, so concurrent different-q corrections
  // merge and same-q concurrency is last writer wins. feedbackRevision is
  // never read or used as a speaker token.
  async correct(campaignId: unknown, turnId: unknown, body: unknown): Promise<RouteResult> {
    const params = validateParams(campaignId, turnId);
    if (!params.ok) return invalidInput(params.issues);
    if (jsonByteLength(body) > SPEAKER_BODY_MAX_BYTES) return bodyTooLarge();
    const checked = plainBodyValidator(body, CORRECTION_BODY_KEYS);
    if (!checked.ok) return invalidInput(checked.issues);
    const issues = checked.issues;
    const input = checked.body;
    if (!isPositiveInteger(input.q)) {
      issues.push(issue("q", "q.invalid"));
    }
    if (
      typeof input.speaker !== "string" ||
      input.speaker.length === 0 ||
      input.speaker.length > CORRECTION_SPEAKER_MAX_UTF16
    ) {
      issues.push(issue("speaker", "speaker.invalid"));
    }
    if (issues.length > 0) return invalidInput(issues);
    const q = input.q as number;
    const speakerRequest = input.speaker as string;
    return this.host.queue.run(params.campaignId, async () => {
      const loaded = await this.host.loadCampaign(params.campaignId);
      if (!loaded.ok) return loaded.result;
      const target = await readTargetTurn(this.host, params.campaignId, params.turnId);
      if (!target.ok) return target.result;
      if (loaded.campaign.speakerConnectionId === null) {
        // Corrections are refused while speaker labels are Off: no write, no
        // model call, no Turn or state edit, and the bounded Off view. Turn
        // existence is still validated first, as in GET status.
        return this.labelsResult(params.turnId, offView());
      }
      const turn = target.turn;
      const scan = scanQuoteSpans(turn.response.prose);
      if (!scan.ok || scan.spans.length === 0) {
        return conflictResult("Speaker labels are not available for this Turn.");
      }
      const spanCount = scan.spans.length;
      if (q < 1 || q > spanCount) {
        return invalidInput([issue("q", "q.out_of_range")]);
      }
      const speakerToken = this.correctionSpeakerToken(speakerRequest, turn);
      if (speakerToken === null) {
        return invalidInput([issue("speaker", "speaker.not_allowed")]);
      }
      for (let attempt = 0; attempt < CAS_ATTEMPTS_MAX; attempt += 1) {
        const progressRead = await this.host.store.readProgress(params.campaignId);
        if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
        if (!progressRead.progress || !progressRead.record) return notFoundResult();
        const progress = progressRead.progress;
        if (!progress.nodes.some((node) => node.turnId === params.turnId)) return notFoundResult();
        const stored = progress.turnAnnotations.find((entry) => entry.turnId === params.turnId)?.speaker;
        if (
          stored === undefined ||
          stored.status !== "ready" ||
          !speakerRowsCoverSpans(stored.quotes, spanCount)
        ) {
          return conflictResult("Speaker labels are not ready for this Turn.");
        }
        const currentRow = stored.quotes.find((row) => row.q === q);
        if (
          currentRow !== undefined &&
          currentRow.speaker === speakerToken &&
          currentRow.origin === "player"
        ) {
          // Idempotent retry: the desired value already landed.
          return this.labelsResult(params.turnId, {
            status: "ready",
            quotes: maskSpeakerQuotes(turn, stored.quotes),
            reason: null,
            failureCode: null,
            retryAvailable: false,
            busy: false,
          });
        }
        const nextSpeaker: SpeakerAnnotationData = {
          status: "ready",
          quotes: stored.quotes.map((row) =>
            row.q === q ? { q, speaker: speakerToken, origin: "player" } : row,
          ),
          failureCode: null,
          updatedAt: this.host.nowIso(),
        };
        const nextAnnotations = mergeTurnSpeaker(progress.turnAnnotations, params.turnId, nextSpeaker);
        const length = canonicalJsonLength(nextAnnotations);
        if (
          length === null ||
          length > TURN_ANNOTATION_LIMITS.charactersMax ||
          nextAnnotations.length > progress.nodes.length
        ) {
          return annotationsFullResult();
        }
        let saved: CapabilityDocumentRecord | null = null;
        try {
          saved = await this.host.store.updateProgress(
            { ...progress, turnAnnotations: nextAnnotations },
            progressRead.record.revision,
            this.host.nowIso(),
          );
        } catch {
          const reread = await this.host.store.readProgress(params.campaignId);
          if (reread.ok && reread.progress) {
            const landed = reread.progress.turnAnnotations.find(
              (entry) => entry.turnId === params.turnId,
            )?.speaker;
            const landedRow = landed?.quotes.find((row) => row.q === q);
            if (
              landed !== undefined &&
              landedRow !== undefined &&
              landedRow.speaker === speakerToken &&
              landedRow.origin === "player"
            ) {
              return this.labelsResult(params.turnId, {
                status: "ready",
                quotes: maskSpeakerQuotes(turn, landed.quotes),
                reason: null,
                failureCode: null,
                retryAvailable: false,
                busy: false,
              });
            }
          }
          return {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.internal,
              message: "The speaker label was not saved. Try again.",
            },
          };
        }
        if (saved) {
          return this.labelsResult(params.turnId, {
            status: "ready",
            quotes: maskSpeakerQuotes(turn, nextSpeaker.quotes),
            reason: null,
            failureCode: null,
            retryAvailable: false,
            busy: false,
          });
        }
        // Document CAS miss: loop with a fresh read and re-apply only the
        // targeted q edit to the fresh rows.
      }
      return conflictResult("The campaign changed. Try again.");
    });
  }

  // Correction choices are You, Not sure (unknown), Not spoken (narration),
  // and NPCs the immutable Turn snapshot says the player knows. A hidden NPC
  // is never assignable, so a crafted request cannot pin a hidden association
  // onto prose. The candidate-list limitation of the UI is not repeated here:
  // the route validates against stateAfter.npcs, not the derived candidate set.
  private correctionSpeakerToken(speaker: string, turn: TurnDocument): string | null {
    if (speaker === "you" || speaker === "unknown" || speaker === "narration") return speaker;
    if (!NPC_ID_PATTERN.test(speaker)) return null;
    const npc = turn.stateAfter.npcs.find((entry) => entry.id === speaker);
    if (npc === undefined || npc.knownToPlayer !== true) return null;
    return speaker;
  }

  // Off transition or connection change: abort in-flight work and drop the
  // slot. The storage write re-checks the connection under the queue, so even
  // a result racing this cancel cannot persist. Stored labels and feedback
  // remain untouched for later re-enable.
  cancelCampaign(campaignId: string): void {
    const slot = this.slots.get(campaignId);
    if (slot !== undefined) {
      this.slots.delete(campaignId);
      slot.controller.abort();
    }
  }

  dispose(): void {
    for (const [campaignId, slot] of this.slots) {
      this.slots.delete(campaignId);
      slot.controller.abort();
    }
    this.transient.clear();
  }
}
