import { FAILURE_CODES, NOTICE_CODES } from "./codes.ts";
import { castNameStrictlyMatches } from "./cast.ts";
import { issue, isPlainObject, type ValidationIssue } from "./issues.ts";
import { codePointLength, truncateCodePoints } from "./canonical.ts";
import { PLAYER_REF, PROBE_LIMITS, RNG_KEY_PATTERN, THREAD_ID_PATTERN } from "./limits.ts";
import { boundNotices, makeNotice, type Notice } from "./notices.ts";
import type {
  ExistingRecords,
  ProbeResponse,
  ValidatedChanges,
  ValidatedFactAdd,
  ValidatedNpcCreate,
  ValidatedNpcUpdate,
  ValidatedPressureCreate,
  ValidatedPressureUpdate,
  ValidatedQuestCreate,
  ValidatedQuestUpdate,
  ValidatedSceneChange,
} from "./response.ts";
import { rulesForVersion, RULES_VERSION, type RulesTable } from "./rules.ts";
import { SAVE_VERSION } from "./save-version.ts";
import {
  isAllowedPressureTransition,
  isAllowedQuestTransition,
  isClosedQuestStatus,
  isOpenQuestStatus,
} from "./transitions.ts";
import { fitSnapshotToBudget, pruneStorySnapshot, recordIdsIn, storyPlanPruneSnapshot } from "./budget.ts";
import { cutModelTextAtWordBoundary, truncateModelText } from "./text.ts";
import {
  checkIdFor,
  cloneCheckOffer,
  cloneCheckResult,
  isInstantOffer,
  isMissBand,
  rollActCheck,
  rollCheck,
  type CheckOffer,
  type CheckResult,
  type CheckSha256,
  type PendingCheck,
} from "./check.ts";
import type { TurnRoll } from "./turn.ts";
import {
  advancePressureClock,
  applyStoredMoveOutcome,
  deliveredMoveForTurn,
  processMoveResolution,
  type MoveSkipFrom,
  type MoveAckInput,
  type PressureEffectState,
  type TurnMove,
} from "./moves.ts";
import type { RegenerationPolicy } from "./regenerate.ts";
import {
  WORLD_SCHEMA_VERSION,
  advanceWorldTime,
  clonePendingMove,
  isInactiveNpcStatus,
  isSceneScopedFact,
  pressureMoveFor,
  sameWorldTime,
  storyEnded,
  validateWorldSnapshot,
  type PendingMove,
  type PlanThread,
  type PressureMoves,
  type WorldCounters,
  type WorldFact,
  type WorldNpc,
  type WorldPlan,
  type WorldPressure,
  type WorldQuest,
  type WorldSnapshot,
  type WorldTime,
} from "./world.ts";
import {
  openingPlanFromDraft,
  pressureFromDraft,
  threadLeftBehindMessage,
  type PlanDraft,
  type ReplanApplication,
} from "./plan.ts";
import { cloneWorldPlan, type ChapterReplanCopy, type TurnDirection } from "./arcs.ts";

export type ReduceSnapshotKind = "opening" | "act" | "roll" | "back_off";

export type ReducePlanInput =
  | { mode: "opening"; draft: PlanDraft; salvageSummary?: string | null }
  | {
      mode: "opening_copied";
      plan: WorldPlan;
      pressureCreate?: ValidatedPressureCreate | null;
    }
  | { mode: "replan"; application: ReplanApplication }
  | { mode: "replan_failed"; outputExhausted?: boolean }
  | { mode: "chapter_replan"; copy: ChapterReplanCopy };

export interface ReduceSnapshotOptions {
  kind: ReduceSnapshotKind;
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
  // Offering act turns roll their check at commit. The seed and hash function
  // are injected so core code stays pure.
  seed?: string | null;
  sha256?: CheckSha256 | null;
  // Roll and back off turns resolve the pending check named by the request.
  checkId?: string;
  // The pressure created by the parent turn's chapter Replan, if any.
  parentChapterReplanPressureId?: string | null;
  // Regeneration reuses the target's copied check and world-move outcome.
  regeneration?: RegenerationPolicy;
  // Rules selection skip. The nearest non-correction ancestor decides it.
  skipFrom?: MoveSkipFrom | null;
  // Code-owned Plan or Replan application for this Turn.
  plan?: ReducePlanInput;
  // The thread selected for a delivered push on an eligible act, if any.
  deliveredPushThreadId?: string | null;
  // The single direction selected after Decision, if any.
  direction?: TurnDirection | null;
  // Hold the world move this turn: select none and deliver no pending move.
  moveHold?: boolean;
  // Records failed: exact prose and code-owned effects commit; model ops do not.
  recordsFailed?: boolean;
}

export interface ReduceSnapshotSuccess {
  ok: true;
  snapshot: WorldSnapshot;
  operations: ValidatedChanges;
  notices: Notice[];
  reducerIssues: ValidationIssue[];
  // The world move delivered in this Turn and its resolution, or null.
  move: TurnMove | null;
  // The chapter number when this Turn ends a chapter, or null.
  chapterEnd: number | null;
  // Non-durable chapter card choice for an immediate world_resolves player
  // close on a due world_resolves turn. Null for every other chapter end.
  chapterChoice: string | null;
  // The instant act roll and the resolved check offer after any dropped link.
  roll: TurnRoll | null;
  resolvedOffer: CheckOffer | null;
}

export interface ReduceSnapshotFailure {
  ok: false;
  code:
    "invalid_input" | "incomplete_opening" | "response_failed" | "snapshot_over_cap" | "snapshot_over_budget";
  failureCodes: string[];
  notices: Notice[];
  issues: ValidationIssue[];
  reducerIssues: ValidationIssue[];
}

export type ReduceSnapshotResult = ReduceSnapshotSuccess | ReduceSnapshotFailure;

// Whole-snapshot capacity failures describe the stored campaign state, not the
// quality of the model output. A repair call cannot make the state fit, so
// callers must not spend one on them.
export function isStateCapacityFailure(failure: ReduceSnapshotFailure): boolean {
  return failure.code === "snapshot_over_budget" || failure.code === "snapshot_over_cap";
}

// The pending move delivered by a regenerated sibling, copied from the stored
// target move exactly as commit and backup validation both expect.
export function storedMoveDelivery(
  parent: WorldSnapshot,
  storedMove: TurnMove | null,
  storyPoint: number,
): PendingMove | null {
  if (storedMove === null) return null;
  const selectedStoryPoint =
    parent.pendingMove !== null && parent.pendingMove.id === storedMove.id
      ? parent.pendingMove.selectedStoryPoint
      : storyPoint;
  return {
    id: storedMove.id,
    pressureId: storedMove.pressureId,
    text: storedMove.text,
    selectedStoryPoint,
    deliveries: storedMove.delivery === 1 ? 0 : 1,
  };
}

// A linked Miss is an established world effect resolved before model record
// operations apply. The reducer and backup validation call this same helper.
export function applyLinkedMissEffect(
  state: PressureEffectState,
  input: {
    checkId: string;
    offer: CheckOffer;
    result: CheckResult;
    storyPoint: number;
    rules: RulesTable;
  },
): void {
  if (!isMissBand(input.result.band) || input.offer.pressureId === undefined) return;
  advancePressureClock(state, {
    pressureId: input.offer.pressureId,
    storyPoint: input.storyPoint,
    ref: input.checkId,
    cause: "check_miss",
    rules: input.rules,
  });
}

// The delivered world move resolution: a fresh model acknowledgement for an
// ordinary model Turn, or the copied stored outcome for regeneration. Both
// commit and validation call this same helper.
export function resolveDeliveredMoveEffect(input: {
  state: PressureEffectState;
  delivered: PendingMove | null;
  usedComplication: boolean;
  regeneration?: RegenerationPolicy;
  storyPoint: number;
  rules: RulesTable;
}): TurnMove | null {
  if (input.regeneration) {
    const stored = input.regeneration.storedMove;
    if (stored === null) return null;
    return applyStoredMoveOutcome({
      state: input.state,
      stored,
      storyPoint: input.storyPoint,
      selectedStoryPoint: input.delivered?.selectedStoryPoint ?? input.storyPoint,
      rules: input.rules,
    });
  }
  const ack: MoveAckInput | null =
    input.delivered !== null
      ? { moveId: input.delivered.id, outcome: input.usedComplication ? "shown" : "deferred" }
      : null;
  return processMoveResolution({
    state: input.state,
    delivered: input.delivered,
    ack,
    storyPoint: input.storyPoint,
    rules: input.rules,
  });
}

export function existingFromSnapshot(snapshot: WorldSnapshot): ExistingRecords {
  return {
    npcs: Object.fromEntries(snapshot.npcs.map((entry) => [entry.id, { status: entry.status }])),
    quests: Object.fromEntries(snapshot.quests.map((entry) => [entry.id, { status: entry.status }])),
    pressures: Object.fromEntries(
      snapshot.pressures.map((entry) => [
        entry.id,
        { status: entry.status, recordsDormantAct: entry.recordsDormantAct },
      ]),
    ),
    facts: Object.fromEntries(snapshot.facts.map((entry) => [entry.id, { status: entry.status }])),
    threads: Object.fromEntries(snapshot.plan.threads.map((entry) => [entry.id, {}])),
  };
}

// Reads the pressure link of a pending move. The direct field read keeps the
// guard tolerant of simple snapshot fixtures.
export function pendingMovePressureIds(snapshot: WorldSnapshot): Set<string> {
  const ids = new Set<string>();
  const record = snapshot as unknown as Record<string, unknown>;
  const move = record.pendingMove;
  if (typeof move === "object" && move !== null && !Array.isArray(move)) {
    const pressureId = (move as Record<string, unknown>).pressureId;
    if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
  }
  return ids;
}

// Reads the pressure links of any pending check or move. A pending check keeps
// its pressure link in offer.pressureId. The direct field fallback keeps the
// guard tolerant of simple test fixtures. Corrections protect both links.
export function pendingPressureIds(snapshot: WorldSnapshot): Set<string> {
  const ids = pendingMovePressureIds(snapshot);
  const record = snapshot as unknown as Record<string, unknown>;
  const check = record.pendingCheck;
  if (typeof check === "object" && check !== null && !Array.isArray(check)) {
    const offer = (check as Record<string, unknown>).offer;
    if (typeof offer === "object" && offer !== null && !Array.isArray(offer)) {
      const pressureId = (offer as Record<string, unknown>).pressureId;
      if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
    } else {
      const pressureId = (check as Record<string, unknown>).pressureId;
      if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
    }
  }
  return ids;
}

function remap(idMap: Map<string, string>, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return idMap.get(value) ?? value;
}

function clonePressure(pressure: WorldPressure): WorldPressure {
  return {
    ...pressure,
    clock: { ...pressure.clock },
    moves: [...pressure.moves] as PressureMoves,
  };
}

// A Records-dormant pressure wakes on a scene change or after this many fresh acts.
const RECORDS_DORMANT_WAKE_ACTS = 6;

function numericFactId(id: string): number {
  const numeric = Number(id.slice(5));
  return Number.isFinite(numeric) ? numeric : Number.MAX_SAFE_INTEGER;
}

// A player close stores finaleHow when present; otherwise the turn recap cut
// to the closeHow bound at a word boundary with trailing punctuation trimmed
// (the final sentence punctuation stays), or a hard cut when no word boundary
// exists, or null.
function closeHowFromResponse(response: ProbeResponse): string | null {
  const finaleHow = typeof response.finaleHow === "string" ? response.finaleHow.trim() : "";
  if (finaleHow.length > 0) return finaleHow;
  const recap = typeof response.recap === "string" ? response.recap.trim() : "";
  if (recap.length === 0) return null;
  if (codePointLength(recap) <= PROBE_LIMITS.closeHowMax) return recap;
  const cut =
    cutModelTextAtWordBoundary(recap, PROBE_LIMITS.closeHowMax, { keepSentencePunctuation: true }) ??
    truncateCodePoints(recap, PROBE_LIMITS.closeHowMax).trim();
  return cut.length > 0 ? cut : null;
}

// An automatic terminal-only close has no established player choice: use an
// explicit finaleHow when Records supplied one, otherwise null (never recap).
function closeHowFromFinaleHow(response: ProbeResponse): string | null {
  const finaleHow = typeof response.finaleHow === "string" ? response.finaleHow.trim() : "";
  return finaleHow.length > 0 ? finaleHow : null;
}

// A player choice on a due world_resolves turn needs a non-empty finaleHow cut
// to the closeHow bound with the same rules Records validation uses. It never
// falls back to the recap.
function finaleChoiceFromResponse(response: ProbeResponse): string | null {
  const finaleHow = typeof response.finaleHow === "string" ? response.finaleHow.trim() : "";
  if (finaleHow.length === 0) return null;
  const bounded =
    codePointLength(finaleHow) > PROBE_LIMITS.closeHowMax
      ? truncateModelText(finaleHow, PROBE_LIMITS.closeHowMax).trim()
      : finaleHow;
  return bounded.length > 0 ? bounded : null;
}

function normalizedQuestThreadTitle(title: string): string {
  return title.toLowerCase().replace(/\p{P}/gu, " ").replace(/\s+/gu, " ").trim();
}

export function reduceSnapshotResponse(
  response: ProbeResponse,
  options: ReduceSnapshotOptions,
): ReduceSnapshotResult {
  const rulesVersion = options.rulesVersion ?? RULES_VERSION;
  const rules = rulesForVersion(rulesVersion);
  const parent = options.parent;
  const storyPoint = options.storyPoint ?? (options.kind === "opening" ? 1 : (parent?.storyPoint ?? 0) + 1);
  const inputIssues: ValidationIssue[] = [];
  if (typeof options.rngKey !== "string" || !RNG_KEY_PATTERN.test(options.rngKey)) {
    inputIssues.push(issue("rngKey", "rngKey.invalid", "Rng key must be 32 lowercase hex characters."));
  }
  if (!Number.isInteger(storyPoint) || storyPoint < 1) {
    inputIssues.push(issue("storyPoint", "storyPoint.invalid", "Story point must be a positive integer."));
  } else if (options.kind === "opening" && storyPoint !== 1) {
    inputIssues.push(issue("storyPoint", "storyPoint.invalid", "An opening story point must be 1."));
  } else if (
    options.kind !== "opening" &&
    (typeof parent?.storyPoint !== "number" || storyPoint !== parent.storyPoint + 1)
  ) {
    inputIssues.push(
      issue(
        "storyPoint",
        "storyPoint.invalid",
        "A turn story point must be the parent story point plus one.",
      ),
    );
  }
  if (!rules || rulesVersion !== RULES_VERSION) {
    inputIssues.push(issue("rulesVersion", "rulesVersion.invalid", `Rules version must be ${SAVE_VERSION}.`));
  }
  if (!isPlainObject(parent) || parent.schemaVersion !== WORLD_SCHEMA_VERSION) {
    inputIssues.push(
      issue("parent", "parent.invalid", `Parent snapshot must be schema version ${SAVE_VERSION}.`),
    );
  }
  if (options.kind === "opening") {
    if (!options.plan || (options.plan.mode !== "opening" && options.plan.mode !== "opening_copied")) {
      inputIssues.push(issue("plan", "plan.required", "An opening needs a validated Plan."));
    }
  } else if (options.plan?.mode === "opening" || options.plan?.mode === "opening_copied") {
    inputIssues.push(issue("plan", "plan.unexpected", "Only an opening applies a Plan."));
  } else if (options.plan && options.kind !== "act") {
    inputIssues.push(issue("plan", "plan.unexpected", "Only an act applies a Replan."));
  }
  if (
    options.kind === "act" &&
    options.regeneration &&
    options.plan &&
    options.plan.mode !== "chapter_replan"
  ) {
    inputIssues.push(
      issue("plan", "plan.unexpected", "A regenerated act copies only a chapter Replan application."),
    );
  }
  if ((options.kind === "roll" || options.kind === "back_off") && isPlainObject(parent)) {
    if (!parent.pendingCheck) {
      inputIssues.push(issue("checkId", "check.not_pending", "A resolving turn needs a pending check."));
    } else if (options.checkId !== undefined && options.checkId !== parent.pendingCheck.id) {
      inputIssues.push(
        issue("checkId", "check.not_pending", "The check id does not match the pending check."),
      );
    } else if (options.kind === "back_off" && parent.pendingCheck.offer.backOff === "none") {
      inputIssues.push(
        issue(
          "checkId",
          "check.back_off_not_allowed",
          "A check that does not allow backing off cannot be backed off.",
        ),
      );
    }
  }
  if (
    options.kind === "act" &&
    ((response.check && !options.regeneration) || options.regeneration?.copiedActRoll != null)
  ) {
    if (typeof options.seed !== "string" || !RNG_KEY_PATTERN.test(options.seed)) {
      inputIssues.push(issue("seed", "check.seed", "A campaign seed is needed to roll a check."));
    }
    if (typeof options.sha256 !== "function") {
      inputIssues.push(issue("check", "check.sha256", "A hash function is needed to roll a check."));
    }
  }
  let deliveredMove: PendingMove | null = null;
  if (
    options.kind !== "opening" &&
    rules &&
    isPlainObject(parent) &&
    parent.schemaVersion === WORLD_SCHEMA_VERSION
  ) {
    if (options.regeneration) {
      deliveredMove = storedMoveDelivery(parent, options.regeneration.storedMove, storyPoint);
    } else {
      const delivered = deliveredMoveForTurn({
        parent,
        storyPoint,
        rulesVersion,
        rules,
        seed: options.seed ?? null,
        sha256: options.sha256 ?? null,
        turnKind: options.kind,
        skipFrom: options.skipFrom ?? null,
        moveHold: options.moveHold === true,
      });
      if (!delivered.ok) {
        inputIssues.push(
          issue(
            delivered.code === "move.seed" ? "seed" : "check",
            delivered.code,
            delivered.code === "move.seed"
              ? "A campaign seed is needed to select a world move."
              : "A hash function is needed to select a world move.",
          ),
        );
      } else {
        deliveredMove = delivered.move;
      }
    }
  }
  const notices: Notice[] = [...(options.notices ?? [])];
  if (inputIssues.length > 0 || !rules) {
    return {
      ok: false,
      code: FAILURE_CODES.invalidInput,
      failureCodes: inputIssues.map((entry) => entry.code),
      notices: boundNotices(notices),
      issues: inputIssues,
      reducerIssues: [],
    };
  }

  const recordsFailed = options.recordsFailed === true;
  const counters: WorldCounters = { ...parent.counters };
  let plan: WorldPlan = cloneWorldPlan(parent.plan);
  const npcs: WorldNpc[] = parent.npcs.map((entry) => ({
    ...entry,
    ...(entry.knows !== undefined ? { knows: [...entry.knows] } : {}),
  }));
  const quests: WorldQuest[] = parent.quests.map((entry) => ({
    ...entry,
    involvedIds: [...entry.involvedIds],
  }));
  // Quests linked to a thread that code closes. Their status change to
  // "abandoned" is deferred until after Records operations apply, so an
  // explicit terminal status from Records on the same Turn wins.
  const threadCloseAbandonments: string[] = [];
  const pressures: WorldPressure[] = parent.pressures.map(clonePressure);
  const facts: WorldFact[] = parent.facts.map((entry) => ({ ...entry }));
  const parentFactIds = new Set(parent.facts.map((entry) => entry.id));
  let scene = { location: parent.scene.location, presentIds: [...parent.scene.presentIds] };
  let time: WorldTime =
    options.kind === "opening"
      ? { day: 1, part: "morning" }
      : { day: parent.time.day, part: parent.time.part };

  const idMap = new Map<string, string>();
  const operations: ValidatedChanges = {
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    threads: { advanced: [], closed: [] },
  };
  const reducerIssues: ValidationIssue[] = [];
  const deliveredMovePressureId = deliveredMove === null ? null : deliveredMove.pressureId;
  // Roll and Back off resolve the parent pending check, so its pressure link
  // counts as pending here too.
  const pendingPressures = pendingPressureIds(parent);
  if (deliveredMovePressureId !== null) pendingPressures.add(deliveredMovePressureId);
  const copiedCheckPressureId =
    options.kind === "act"
      ? (options.regeneration?.copiedCheck?.offer.pressureId ??
        options.regeneration?.copiedActRoll?.offer.pressureId)
      : undefined;
  if (copiedCheckPressureId !== undefined) pendingPressures.add(copiedCheckPressureId);
  // A chapter-Replan pressure is created in its act. That act has no parent
  // copy of the record, so the Roll or Back off reads the creating pressure
  // id from the parent Turn's chapter Replan copy.
  const chapterReplanPressureId =
    options.kind === "act" && options.plan?.mode === "chapter_replan" && options.plan.copy.mode === "replan"
      ? (options.plan.copy.pressureCreate?.id ?? null)
      : options.kind === "roll" || options.kind === "back_off"
        ? (options.parentChapterReplanPressureId ?? null)
        : null;
  const isChapterReplanPressure = (pressure: WorldPressure): boolean =>
    chapterReplanPressureId !== null && pressure.id === chapterReplanPressureId;
  const reject = (path: string, code: string, message: string) => {
    notices.push(makeNotice(NOTICE_CODES.operationRejected, path, message));
    reducerIssues.push(issue(path, code, message));
  };
  const dropOptionalLink = (path: string) => {
    notices.push(
      makeNotice(NOTICE_CODES.optionalRefDropped, path, "An unknown optional reference was removed."),
    );
    reducerIssues.push(issue(path, "optional_ref_unknown", "An unknown optional reference was removed."));
  };
  const dropModelItem = (path: string, message: string) => {
    notices.push(makeNotice(NOTICE_CODES.recordsItemDropped, path, message));
  };
  const resolveOfferPressureLink = (source: CheckOffer): CheckOffer => {
    if (source.pressureId === undefined) return source;
    const linked = pressures.find((entry) => entry.id === source.pressureId);
    if (linked && (linked.status === "active" || linked.status === "dormant")) return source;
    const { pressureId: _dropped, ...rest } = source;
    notices.push(
      makeNotice(
        NOTICE_CODES.checkLinkDropped,
        "checkDecision.pressureId",
        "An inactive pressure link was removed.",
      ),
    );
    reducerIssues.push(
      issue(
        "checkDecision.pressureId",
        "optional_ref_inactive",
        "An optional pressure link did not point to an active or dormant pressure.",
      ),
    );
    return rest;
  };
  const openQuestCount = () => quests.filter((entry) => isOpenQuestStatus(entry.status)).length;
  const activeFactCount = () => facts.filter((entry) => entry.status === "active").length;
  const sceneScoped = (fact: WorldFact): boolean => isSceneScopedFact(fact, { npcs, quests });
  const activeSceneFactCount = () =>
    facts.filter((entry) => entry.status === "active" && sceneScoped(entry)).length;
  const liveThreadIds = () => new Set(plan.threads.map((thread) => thread.id));
  const unlinkQuestsFromThread = (threadId: string, message: string) => {
    for (const quest of quests) {
      if (quest.threadId !== threadId) continue;
      if (isOpenQuestStatus(quest.status)) {
        threadCloseAbandonments.push(quest.id);
      }
      delete quest.threadId;
      operations.quests.push({
        op: "update",
        id: quest.id,
        changes: { threadId: null },
        origin: "thread_closed",
      });
      notices.push(makeNotice(NOTICE_CODES.threadClosed, `quests.${quest.id}`, message));
    }
  };

  const addPressureCreate = (pressureCreate: ValidatedPressureCreate): void => {
    if (pressures.length >= rules.caps.pressures) {
      notices.push(
        makeNotice(
          NOTICE_CODES.chapterPressureLimit,
          "pressures",
          "The resolved pressure limit prevented a new chapter pressure.",
        ),
      );
      return;
    }
    const pressureIdNumber = Number(pressureCreate.id.slice("pressure:".length));
    if (Number.isInteger(pressureIdNumber) && pressureIdNumber > 0) {
      counters.pressure = Math.max(counters.pressure, pressureIdNumber);
    }
    pressures.push({
      id: pressureCreate.id,
      name: pressureCreate.name,
      goal: pressureCreate.goal,
      sign: pressureCreate.sign,
      consequence: pressureCreate.consequence,
      status: pressureCreate.status,
      clock: { ...pressureCreate.clock },
      cadence: pressureCreate.cadence,
      lastMoveStoryPoint: pressureCreate.lastMoveStoryPoint,
      nudgedStoryPoint: pressureCreate.nudgedStoryPoint,
      moves: [...pressureCreate.moves] as PressureMoves,
      triggerShown: false,
      recordsDormantAct: null,
    });
    operations.pressures.push({
      ...pressureCreate,
      clock: { ...pressureCreate.clock },
      moves: [...pressureCreate.moves] as PressureMoves,
    });
  };

  // Plan/Replan code-owned effects apply before Records effects.
  let storyCauseLog: WorldSnapshot["causeLog"] | null = null;
  if (options.kind === "opening" && options.plan?.mode === "opening") {
    const opening = options.plan;
    const built = openingPlanFromDraft(opening.draft, counters.thread + 1);
    plan = built.plan;
    counters.thread = built.nextThreadCounter;
    if (opening.salvageSummary) {
      notices.push(makeNotice(NOTICE_CODES.planSalvaged, "plan", opening.salvageSummary));
    }
    const pressureDraft = opening.draft.pressures[0];
    if (pressureDraft !== undefined) {
      if (pressures.length >= rules.caps.pressures) {
        notices.push(
          makeNotice(
            NOTICE_CODES.leadCapSkipped,
            "pressures",
            "The pressure cap prevented opening pressure creation.",
          ),
        );
      } else {
        counters.pressure += 1;
        const id = `pressure:${counters.pressure}`;
        const pressure = pressureFromDraft(pressureDraft, { id, storyPoint, rules });
        pressures.push(pressure);
        operations.pressures.push({
          op: "create",
          id,
          name: pressure.name,
          goal: pressure.goal,
          sign: pressure.sign,
          consequence: pressure.consequence,
          moves: [...pressure.moves] as PressureMoves,
          status: "active",
          clock: { ...pressure.clock },
          cadence: pressure.cadence,
          lastMoveStoryPoint: pressure.lastMoveStoryPoint,
          nudgedStoryPoint: pressure.nudgedStoryPoint,
        });
      }
    }
  } else if (options.kind === "opening" && options.plan?.mode === "opening_copied") {
    const copied = options.plan;
    plan = cloneWorldPlan(copied.plan);
    const liveNumbers = plan.threads
      .map((thread) => Number(thread.id.slice("thread:".length)))
      .filter((value) => Number.isInteger(value) && value > 0);
    counters.thread = Math.max(counters.thread, ...liveNumbers);
    const pressureCreate = copied.pressureCreate ?? null;
    if (pressureCreate !== null) {
      if (pressures.length >= rules.caps.pressures) {
        notices.push(
          makeNotice(
            NOTICE_CODES.leadCapSkipped,
            "pressures",
            "The pressure cap prevented opening pressure creation.",
          ),
        );
      } else {
        addPressureCreate(pressureCreate);
      }
    }
  } else if (options.kind === "act" && options.plan?.mode === "replan") {
    const application = options.plan.application;
    plan = cloneWorldPlan(application.plan);
    counters.thread = Math.max(counters.thread, application.nextThreadCounter);
    for (const closedId of application.closedIds) {
      if (!operations.threads.closed.includes(closedId)) operations.threads.closed.push(closedId);
      unlinkQuestsFromThread(closedId, "A quest link to a closed thread was removed.");
    }
    if (application.reinsertedIds.length > 0) {
      for (const reinsertedId of application.reinsertedIds) {
        notices.push(
          makeNotice(
            NOTICE_CODES.replanThreadRestored,
            "plan.threads",
            `Replan omission restored thread ${reinsertedId}.`,
          ),
        );
      }
    }
  } else if (options.kind === "act" && options.plan?.mode === "replan_failed") {
    plan.lastReplanAttemptStoryPoint = storyPoint;
    if (options.plan.outputExhausted === true) plan.planOutputExhaustedAct = plan.actCount + 1;
  } else if (options.kind === "act" && options.plan?.mode === "chapter_replan") {
    const copy = options.plan.copy;
    const parentThreads = parent.plan.threads;
    plan = cloneWorldPlan(copy.plan);
    counters.thread = Math.max(counters.thread, copy.nextThreadCounter);
    for (const closedId of copy.closedIds) {
      if (!operations.threads.closed.includes(closedId)) operations.threads.closed.push(closedId);
      unlinkQuestsFromThread(closedId, "A quest link to a closed thread was removed.");
    }
    if (copy.mode === "replan" || copy.mode === "story") {
      if (copy.mode === "story") {
        // Story Plan applies in the same world: remove closed or expired fact
        // stubs, resolved pressures that nothing in the new snapshot
        // references, and those pressures' causeLog entries. This runs before
        // the pressure cap check so freed room accepts a new story pressure.
        // Ids and earlier Turns keep their own snapshots.
        const pruned = pruneStorySnapshot(
          storyPlanPruneSnapshot({
            parent,
            plan,
            counters,
            closedIds: copy.closedIds,
            nextThreadCounter: copy.nextThreadCounter,
          }),
        );
        facts.splice(0, facts.length, ...pruned.facts);
        pressures.splice(0, pressures.length, ...pruned.pressures);
        storyCauseLog = pruned.causeLog;
      }
      if (copy.pressureCreate !== null) addPressureCreate(copy.pressureCreate);
      if (copy.pressureNotice === "missing") {
        notices.push(
          makeNotice(NOTICE_CODES.chapterPressureMissing, "planCall", "The chapter has no pressure."),
        );
      } else if (copy.pressureNotice === "limit") {
        notices.push(
          makeNotice(
            NOTICE_CODES.chapterPressureLimit,
            "pressures",
            "The resolved pressure limit prevented a new chapter pressure.",
          ),
        );
      }
      for (let index = 0; index < parentThreads.length; index += 1) {
        const thread = parentThreads[index];
        if (thread === undefined) continue;
        if (!thread.inPlay || !copy.closedIds.includes(thread.id)) continue;
        if (index === 0 && !parent.plan.mainVacant) continue;
        const outcome = copy.dropped.find((entry) => entry.id === thread.id)?.outcome ?? null;
        notices.push(
          makeNotice(
            NOTICE_CODES.threadLeftBehind,
            `plan.threads.${thread.id}`,
            threadLeftBehindMessage(thread.title, outcome),
          ),
        );
      }
    } else if (copy.mode === "promote") {
      notices.push(
        makeNotice(
          NOTICE_CODES.chapterReplanFailed,
          "planCall",
          "The chapter Replan failed. A side thread was promoted to main.",
        ),
      );
      notices.push(
        makeNotice(
          NOTICE_CODES.chapterReplanPromoted,
          "planCall",
          "The next chapter plan failed, so an existing side goal now leads the story for now.",
        ),
      );
    } else {
      plan.lastReplanAttemptStoryPoint = storyPoint;
      if (storyEnded(plan)) {
        notices.push(
          makeNotice(
            NOTICE_CODES.storyPlanFailed,
            "planCall",
            "The new story plan failed. The next attempt waits for the normal gap.",
          ),
        );
      } else {
        notices.push(
          makeNotice(
            NOTICE_CODES.chapterReplanFailed,
            "planCall",
            "The chapter Replan failed. The next attempt waits for the normal gap.",
          ),
        );
      }
    }
  }

  const currentActCount = options.kind === "act" ? plan.actCount + 1 : plan.actCount;
  if (options.kind === "act") plan.actCount = currentActCount;
  if (options.kind === "act" && options.regeneration?.copiedPlanOutputExhaustedAct !== undefined) {
    plan.planOutputExhaustedAct = options.regeneration.copiedPlanOutputExhaustedAct;
  }

  const newSceneApplied = !recordsFailed && response.changes.scene?.newScene === true;
  for (const pressure of pressures) {
    if (pressure.status !== "dormant" || pressure.recordsDormantAct === null) continue;
    const wakeByAct =
      options.kind === "act" && currentActCount - pressure.recordsDormantAct >= RECORDS_DORMANT_WAKE_ACTS;
    if (!newSceneApplied && !wakeByAct) continue;
    pressure.status = "active";
    pressure.recordsDormantAct = null;
    operations.pressures.push({ op: "update", id: pressure.id, changes: { status: "active" } });
  }

  // A regenerated held act stores no move and carries the parent pending move
  // unchanged. Only a hold reaches this state: an unheld act delivers it.
  const regeneratedHeldCarry =
    options.regeneration !== undefined &&
    options.kind === "act" &&
    options.regeneration.storedMove === null &&
    parent.pendingMove !== null
      ? clonePendingMove(parent.pendingMove)
      : null;
  const effectState: PressureEffectState = {
    pressures,
    carriedEvents: [],
    causeLog: (storyCauseLog ?? parent.causeLog).map((entry) => ({ ...entry })),
    pendingMove:
      options.kind === "opening"
        ? null
        : options.regeneration !== undefined
          ? regeneratedHeldCarry
          : deliveredMove === null
            ? options.moveHold === true && parent.pendingMove !== null
              ? clonePendingMove(parent.pendingMove)
              : null
            : clonePendingMove(deliveredMove),
  };

  // A linked Miss is an established fact resolved before model record
  // operations apply.
  if (options.kind === "roll" && parent.pendingCheck !== null) {
    applyLinkedMissEffect(effectState, {
      checkId: parent.pendingCheck.id,
      offer: parent.pendingCheck.offer,
      result: parent.pendingCheck.result,
      storyPoint,
      rules,
    });
  }

  // Instant offering acts roll and apply any linked Miss at the Roll point,
  // after chapter Replan pressures exist and before model record operations.
  let instantActRoll: TurnRoll | null = null;
  let resolvedOffer: CheckOffer | null = null;
  let instantOfferResolved = false;
  if (
    options.kind === "act" &&
    (response.check !== undefined || options.regeneration?.copiedActRoll != null)
  ) {
    let candidateOffer: CheckOffer | null = null;
    let copiedExpectedRoll: TurnRoll | null = null;
    if (options.regeneration?.copiedActRoll != null) {
      candidateOffer = cloneCheckOffer(options.regeneration.copiedActRoll.offer);
      copiedExpectedRoll = options.regeneration.copiedActRoll.roll;
    } else if (options.regeneration === undefined && response.check !== undefined) {
      candidateOffer = cloneCheckOffer(response.check);
    }
    if (candidateOffer !== null && isInstantOffer(candidateOffer)) {
      const offer = resolveOfferPressureLink(candidateOffer);
      const rolled = rollActCheck({
        seed: options.seed as string,
        storyPoint,
        rngKey: options.rngKey,
        offer,
        sha256: options.sha256 as CheckSha256,
      });
      const roll: TurnRoll = {
        checkId: rolled.checkId,
        dice: [...rolled.result.dice],
        total: rolled.result.total,
        band: rolled.result.band,
      };
      if (
        copiedExpectedRoll !== null &&
        (roll.checkId !== copiedExpectedRoll.checkId ||
          roll.total !== copiedExpectedRoll.total ||
          roll.band !== copiedExpectedRoll.band ||
          roll.dice.length !== copiedExpectedRoll.dice.length ||
          roll.dice.some((die, index) => die !== copiedExpectedRoll.dice[index]))
      ) {
        return {
          ok: false,
          code: FAILURE_CODES.invalidInput,
          failureCodes: ["roll.copy_mismatch"],
          notices: boundNotices(notices),
          issues: [issue("roll", "roll.copy_mismatch", "A regenerated act roll must match its copied roll.")],
          reducerIssues,
        };
      }
      applyLinkedMissEffect(effectState, {
        checkId: roll.checkId,
        offer,
        result: rolled.result,
        storyPoint,
        rules,
      });
      instantActRoll = roll;
      resolvedOffer = offer;
      instantOfferResolved = true;
    }
  }

  const direction: TurnDirection | null =
    options.kind === "opening"
      ? null
      : (options.direction ??
        (typeof options.deliveredPushThreadId === "string" && options.deliveredPushThreadId.length > 0
          ? { kind: "push", threadId: options.deliveredPushThreadId }
          : null));
  const newFactIds = new Set<string>();
  const rescheduledDueQuestIds = new Set<string>();
  let questBackstop = false;
  const questProgressThreadIds = new Set<string>();
  const pushDelivered = direction !== null && (direction.kind === "push" || direction.kind === "main_beat");

  if (!recordsFailed) {
    // NPCs first.
    for (const [index, op] of response.changes.npcs.entries()) {
      const path = `changes.npcs[${index}]`;
      if (op.op === "create") {
        if (npcs.length >= rules.caps.npcs) {
          reject(path, "operation_rejected", "The NPC record cap was reached.");
          continue;
        }
        counters.npc += 1;
        const id = `npc:${counters.npc}`;
        idMap.set(op.id, id);
        const created: ValidatedNpcCreate = {
          op: "create",
          id,
          name: op.name,
          knownToPlayer: op.knownToPlayer ?? true,
          ...(op.role !== undefined ? { role: op.role } : {}),
          ...(op.summary !== undefined ? { summary: op.summary } : {}),
          ...(op.appearance !== undefined ? { appearance: op.appearance } : {}),
          ...(op.speech !== undefined ? { speech: op.speech } : {}),
          ...(op.want !== undefined ? { want: op.want } : {}),
          ...(op.nextAction !== undefined ? { nextAction: op.nextAction } : {}),
          ...(op.status !== undefined ? { status: op.status } : {}),
          ...(op.learned !== undefined ? { learned: op.learned } : {}),
        };
        operations.npcs.push(created);
        npcs.push({
          id,
          name: op.name,
          knownToPlayer: op.knownToPlayer ?? true,
          ...(op.role !== undefined ? { role: op.role } : {}),
          ...(op.summary !== undefined ? { summary: op.summary } : {}),
          ...(op.appearance !== undefined ? { appearance: op.appearance } : {}),
          ...(op.speech !== undefined ? { speech: op.speech } : {}),
          ...(op.want !== undefined ? { want: op.want } : {}),
          ...(op.nextAction !== undefined ? { nextAction: op.nextAction } : {}),
          status: op.status ?? "active",
          ...(op.learned !== undefined ? { knows: [op.learned] } : {}),
        });
      } else {
        const target = remap(idMap, op.id) as string;
        const record = npcs.find((entry) => entry.id === target);
        if (!record) {
          reject(path, "operation_rejected", "An NPC update target was not found.");
          continue;
        }
        const updated: ValidatedNpcUpdate = { op: "update", id: target, changes: { ...op.changes } };
        if (
          updated.changes.name !== undefined &&
          npcs.some(
            (entry) =>
              entry.id !== record.id &&
              !isInactiveNpcStatus(entry.status) &&
              castNameStrictlyMatches(updated.changes.name as string, entry.name),
          )
        ) {
          delete updated.changes.name;
          notices.push(
            makeNotice(
              NOTICE_CODES.npcNameCollision,
              `${path}.changes.name`,
              "The new name matches another active person. The rename was omitted.",
            ),
          );
        }
        if (Object.keys(updated.changes).length === 0) continue;
        for (const [key, value] of Object.entries(updated.changes)) {
          if (value === undefined) continue;
          if (key === "learned") {
            const learned = (value as string).trim();
            if (learned.length === 0) continue;
            const existing = record.knows ?? [];
            const lower = learned.toLowerCase();
            if (!existing.some((item) => item.trim().toLowerCase() === lower)) {
              const next = [...existing, learned];
              record.knows = next.slice(-PROBE_LIMITS.knowsMax);
            }
            continue;
          }
          (record as unknown as Record<string, unknown>)[key] = value;
        }
        operations.npcs.push(updated);
      }
    }

    // Pressures second: status-only updates. Creation is code-owned in the
    // opening Plan.
    for (const [index, op] of response.changes.pressures.entries()) {
      const path = `changes.pressures[${index}]`;
      if (op.op === "create") {
        reject(path, "pressure.code_owned", "Pressure creation is code-owned by the opening Plan.");
        continue;
      }
      const target = remap(idMap, op.id) as string;
      const record = pressures.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "A pressure update target was not found.");
        continue;
      }
      const nextStatus = op.changes.status;
      if (nextStatus === undefined) {
        reject(path, "operation.empty", "A pressure update needs a status.");
        continue;
      }
      if (nextStatus === record.status) continue;
      // A triggered pressure is a code-set latched state that code resolves at
      // chapter end. A Records proposal to set it back to active changes
      // nothing, so treat it as a no-op instead of a rejected transition.
      if (record.status === "triggered" && nextStatus === "active") continue;
      if (nextStatus === "resolved") {
        reject(`${path}.changes.status`, "invalid_transition", "Records cannot resolve a pressure.");
        continue;
      }
      if (nextStatus === "active" && record.status === "dormant" && record.recordsDormantAct === null) {
        reject(
          `${path}.changes.status`,
          "invalid_transition",
          "Only the player can wake a pressure they set dormant.",
        );
        continue;
      }
      if (!isAllowedPressureTransition(record.status, nextStatus)) {
        reject(`${path}.changes.status`, "invalid_transition", "This pressure status change is not valid.");
        continue;
      }
      if (nextStatus === "dormant" && isChapterReplanPressure(record)) {
        reject(
          `${path}.changes.status`,
          "invalid_transition",
          "A pressure created by the current chapter Replan cannot change status yet.",
        );
        continue;
      }
      if (nextStatus === "dormant" && pendingPressures.has(target)) {
        reject(
          `${path}.changes.status`,
          "invalid_transition",
          "A pressure with a pending move or check cannot be resolved or made dormant.",
        );
        continue;
      }
      record.status = nextStatus;
      record.recordsDormantAct = nextStatus === "dormant" ? currentActCount : null;
      if (options.kind !== "opening" && record.id !== deliveredMovePressureId) {
        record.nudgedStoryPoint = storyPoint;
      }
      const updated: ValidatedPressureUpdate = {
        op: "update",
        id: target,
        changes: { status: nextStatus },
      };
      operations.pressures.push(updated);
    }

    // Quests third.
    for (const [index, op] of response.changes.quests.entries()) {
      const path = `changes.quests[${index}]`;
      if (op.op === "create") {
        if (openQuestCount() >= rules.caps.openQuests) {
          reject(path, "operation_rejected", "The open quest cap was reached.");
          continue;
        }
        counters.quest += 1;
        const id = `quest:${counters.quest}`;
        idMap.set(op.id, id);
        let giver = remap(idMap, op.giver);
        if (op.giver !== undefined) {
          if (giver === undefined || !npcs.some((entry) => entry.id === giver)) {
            dropOptionalLink(`${path}.giver`);
            giver = undefined;
          }
        }
        let involved: string[] | undefined;
        if (op.involved !== undefined) {
          involved = [];
          op.involved.forEach((entry, entryIndex) => {
            const target = remap(idMap, entry) ?? entry;
            if (npcs.some((npc) => npc.id === target)) {
              involved?.push(target);
            } else {
              dropOptionalLink(`${path}.involved[${entryIndex}]`);
            }
          });
          if (involved.length > 8) involved = involved.slice(0, 8);
        }
        let pressureId = remap(idMap, op.pressureId);
        if (op.pressureId !== undefined) {
          if (pressureId === undefined || !pressures.some((entry) => entry.id === pressureId)) {
            dropOptionalLink(`${path}.pressureId`);
            pressureId = undefined;
          }
        }
        let threadId: string | undefined;
        if (op.threadId !== undefined) {
          if (THREAD_ID_PATTERN.test(op.threadId) && liveThreadIds().has(op.threadId)) {
            threadId = op.threadId;
          } else {
            dropOptionalLink(`${path}.threadId`);
          }
        } else {
          // Backstop for an omitted threadId: link only to a single live thread
          // whose title matches exactly after case, whitespace, and punctuation
          // normalization. Explicit threadId values are never overridden.
          const titleKey = normalizedQuestThreadTitle(op.title);
          if (titleKey.length > 0) {
            const liveIds = liveThreadIds();
            const matches = plan.threads.filter(
              (thread) => liveIds.has(thread.id) && normalizedQuestThreadTitle(thread.title) === titleKey,
            );
            if (matches.length === 1 && matches[0] !== undefined) threadId = matches[0].id;
          }
        }
        const status = op.status ?? "offered";
        const created: ValidatedQuestCreate = {
          op: "create",
          id,
          title: op.title,
          kind: op.kind,
          status,
          objective: op.objective,
          ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
          ...(giver !== undefined ? { giver } : {}),
          ...(involved !== undefined ? { involved } : {}),
          ...(pressureId !== undefined ? { pressureId } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
          ...(op.due !== undefined ? { due: op.due } : {}),
        };
        operations.quests.push(created);
        quests.push({
          id,
          title: op.title,
          kind: op.kind,
          status,
          objective: op.objective,
          ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
          ...(giver !== undefined ? { giverId: giver } : {}),
          involvedIds: involved ?? [],
          ...(pressureId !== undefined ? { pressureId } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
          due: op.due ?? null,
          dueShownStoryPoint: null,
        });
        if (op.kind === "main" || status === "active") {
          questBackstop = true;
          if (threadId !== undefined) questProgressThreadIds.add(threadId);
        }
      } else {
        const target = remap(idMap, op.id) as string;
        const record = quests.find((entry) => entry.id === target);
        if (!record) {
          reject(path, "operation_rejected", "A quest update target was not found.");
          continue;
        }
        const previousStatus = record.status;
        const nextStatus = op.changes.status;
        if (nextStatus !== undefined) {
          if (!isAllowedQuestTransition(record.status, nextStatus)) {
            reject(`${path}.changes.status`, "invalid_transition", "This quest status change is not valid.");
            continue;
          }
          const wasOpen = isOpenQuestStatus(record.status);
          const willBeOpen = isOpenQuestStatus(nextStatus);
          if (!wasOpen && willBeOpen && openQuestCount() >= rules.caps.openQuests) {
            reject(`${path}.changes.status`, "operation_rejected", "The open quest cap was reached.");
            continue;
          }
        }
        const changes: ValidatedQuestUpdate["changes"] = { ...op.changes };
        if (changes.pressureId !== undefined) {
          const mapped = idMap.get(changes.pressureId) ?? changes.pressureId;
          if (pressures.some((entry) => entry.id === mapped)) {
            changes.pressureId = mapped;
          } else {
            delete changes.pressureId;
            dropOptionalLink(`${path}.changes.pressureId`);
          }
        }
        if (changes.threadId !== undefined) {
          if (
            typeof changes.threadId !== "string" ||
            !THREAD_ID_PATTERN.test(changes.threadId) ||
            !liveThreadIds().has(changes.threadId)
          ) {
            delete changes.threadId;
            dropOptionalLink(`${path}.changes.threadId`);
          }
        }
        if (Object.keys(changes).length === 0) {
          reject(path, "operation.empty", "An update needs at least one supported field.");
          continue;
        }
        const updated: ValidatedQuestUpdate = { op: "update", id: target, changes };
        for (const [key, value] of Object.entries(changes)) {
          if (value === undefined) continue;
          if (key === "due") continue;
          if (key === "threadId" && value === null) delete record.threadId;
          else (record as unknown as Record<string, unknown>)[key] = value;
        }
        if (changes.due !== undefined) {
          const dueChanged = !sameWorldTime(record.due, changes.due);
          record.due = changes.due;
          if (dueChanged) {
            record.dueShownStoryPoint = null;
            rescheduledDueQuestIds.add(record.id);
          }
        }
        if (nextStatus === "active" && previousStatus === "offered") {
          questBackstop = true;
          if (record.threadId !== undefined && liveThreadIds().has(record.threadId)) {
            questProgressThreadIds.add(record.threadId);
          }
        }
        if (
          options.kind !== "opening" &&
          changes.status !== undefined &&
          changes.status !== previousStatus &&
          record.pressureId !== undefined
        ) {
          const linked = pressures.find((entry) => entry.id === record.pressureId);
          if (linked && linked.id !== deliveredMovePressureId) linked.nudgedStoryPoint = storyPoint;
        }
        operations.quests.push(updated);
      }
    }

    // Facts fourth. Every close applies before every add, so a close in the
    // same reply frees room before the active fact cap is checked.
    for (const [index, op] of response.changes.facts.entries()) {
      if (op.op !== "close") continue;
      const path = `changes.facts[${index}]`;
      const target = remap(idMap, op.id) ?? op.id;
      const record = facts.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "A fact close target was not found.");
        continue;
      }
      if (record.status !== "active") {
        reject(`${path}.id`, "invalid_transition", "Only an active fact can be closed.");
        continue;
      }
      record.status = "closed";
      operations.facts.push({ op: "close", id: target });
    }
    const factCapClosedIds: string[] = [];
    for (const [index, op] of response.changes.facts.entries()) {
      if (op.op !== "add") continue;
      const path = `changes.facts[${index}]`;
      // Classify the new fact before the cap check, without side effects.
      let about = remap(idMap, op.about);
      let droppedAbout = false;
      if (op.about !== undefined && about !== PLAYER_REF) {
        const exists =
          about !== undefined &&
          (npcs.some((entry) => entry.id === about) ||
            quests.some((entry) => entry.id === about) ||
            pressures.some((entry) => entry.id === about) ||
            facts.some((entry) => entry.id === about));
        if (!exists) {
          droppedAbout = true;
          about = undefined;
        }
      }
      const kind = op.kind;
      const candidateIsScene = isSceneScopedFact(
        { kind, ...(about !== undefined ? { aboutId: about } : {}) },
        { npcs, quests },
      );
      if (activeFactCount() >= rules.caps.activeFacts) {
        const oldestActiveScene = facts
          .filter((fact) => fact.status === "active" && sceneScoped(fact))
          .sort((left, right) => numericFactId(left.id) - numericFactId(right.id))[0];
        let victim = oldestActiveScene;
        if (victim === undefined && !candidateIsScene) {
          victim = facts
            .filter((fact) => fact.status === "active" && fact.kind === "clue" && !sceneScoped(fact))
            .sort((left, right) => numericFactId(left.id) - numericFactId(right.id))[0];
        }
        if (victim === undefined) {
          reject(path, "operation_rejected", "The active fact cap was reached.");
          continue;
        }
        victim.status = "closed";
        operations.facts.push({ op: "close", id: victim.id, reason: "fact_cap" });
        factCapClosedIds.push(victim.id);
      }
      if (droppedAbout) dropOptionalLink(`${path}.about`);
      counters.fact += 1;
      const id = `fact:${counters.fact}`;
      idMap.set(op.id, id);
      const created: ValidatedFactAdd = {
        op: "add",
        id,
        text: op.text,
        kind,
        ...(about !== undefined ? { about } : {}),
        ...(op.due !== undefined ? { due: op.due } : {}),
      };
      operations.facts.push(created);
      facts.push({
        id,
        text: op.text,
        kind,
        ...(about !== undefined ? { aboutId: about } : {}),
        status: "active",
        due: op.due ?? null,
        dueShownStoryPoint: null,
      });
      newFactIds.add(id);
    }
    if (factCapClosedIds.length > 0) {
      notices.push(
        makeNotice(
          NOTICE_CODES.factCapRecycled,
          "facts",
          `Closed ${factCapClosedIds.length} old facts to make room for new ones.`,
        ),
      );
    }

    // Scene last.
    if (response.changes.scene) {
      let present: string[] | undefined;
      if (response.changes.scene.present !== undefined) {
        present = [];
        response.changes.scene.present.forEach((entry, entryIndex) => {
          const target = remap(idMap, entry) ?? entry;
          if (target === PLAYER_REF || npcs.some((npc) => npc.id === target)) {
            present?.push(target);
          } else {
            dropOptionalLink(`changes.scene.present[${entryIndex}]`);
          }
        });
        if (present.length > PROBE_LIMITS.scenePresentMax) {
          present = present.slice(0, PROBE_LIMITS.scenePresentMax);
        }
      }
      const sceneOp: ValidatedSceneChange = {
        location: response.changes.scene.location,
        ...(present !== undefined ? { present } : {}),
        ...(response.changes.scene.newScene === true ? { newScene: true } : {}),
      };
      operations.scene = sceneOp;
      scene = {
        location: response.changes.scene.location,
        presentIds: present ?? [...parent.scene.presentIds],
      };
      if (response.changes.scene.time) {
        if (options.kind === "opening") {
          time = { day: 1, part: response.changes.scene.time.part };
        } else {
          const next = advanceWorldTime(time, response.changes.scene.time);
          if (next === null) {
            notices.push(
              makeNotice(
                NOTICE_CODES.timeInvalid,
                "changes.scene.time",
                "The time change passed Day 9999 and was dropped.",
              ),
            );
          } else {
            time = next;
          }
        }
      }
    }
  }

  // Thread effects: opening carve-out first, then one algorithm for other
  // model Turns with closed-wins precedence.
  const cleanThreadList = (raw: readonly string[] | undefined, label: string): string[] => {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    raw.forEach((entry, index) => {
      if (index >= 3) {
        dropModelItem(`${label}[${index}]`, "A thread list entry over the limit was removed.");
        return;
      }
      if (typeof entry !== "string") return;
      const id = entry.trim();
      if (!THREAD_ID_PATTERN.test(id)) {
        dropModelItem(`${label}`, "An invalid thread id was removed.");
        return;
      }
      if (seen.has(id)) return;
      if (!plan.threads.some((thread) => thread.id === id)) {
        dropModelItem(`${label}`, "An unknown thread id was removed.");
        return;
      }
      seen.add(id);
      out.push(id);
    });
    return out;
  };

  const hasOpenLinkedQuest = (threadId: string): boolean =>
    quests.some((quest) => quest.threadId === threadId && isOpenQuestStatus(quest.status));

  const createFallbackLead = (candidates: readonly PlanThread[]): void => {
    if (openQuestCount() >= rules.caps.openQuests) {
      notices.push(
        makeNotice(
          NOTICE_CODES.leadCapSkipped,
          "quests",
          "The open quest cap prevented a fallback Lead; no record was evicted.",
        ),
      );
      return;
    }
    const target = candidates.find((thread) => !hasOpenLinkedQuest(thread.id));
    if (target === undefined) return;
    counters.quest += 1;
    const id = `quest:${counters.quest}`;
    quests.push({
      id,
      title: target.title,
      kind: "side",
      status: "offered",
      objective: target.objective,
      involvedIds: [],
      threadId: target.id,
      due: null,
      dueShownStoryPoint: null,
    });
    operations.quests.push({
      op: "create",
      id,
      title: target.title,
      kind: "side",
      status: "offered",
      objective: target.objective,
      threadId: target.id,
      origin: "thread_progress",
    });
  };

  const applyPushEffect = (pushThreadId: string | null, progressedIds: ReadonlySet<string>): void => {
    if (pushThreadId === null) return;
    const thread = plan.threads.find((entry) => entry.id === pushThreadId);
    if (!thread) return;
    thread.lastPushAct = currentActCount;
    if (progressedIds.has(thread.id)) return;
    thread.inPlay = true;
    thread.pushes = Math.min(2, thread.pushes + 1) as 0 | 1 | 2;
  };

  const parentMain = parent.plan.mainVacant ? null : (parent.plan.threads[0] ?? null);
  const parentMainId = parentMain?.id ?? null;
  const parentMainStage = parentMain?.stage ?? null;
  const currentMainId = plan.mainVacant ? null : (plan.threads[0]?.id ?? null);
  const mainStageBeforeRecords = plan.mainVacant ? null : (plan.threads[0]?.stage ?? null);
  const actHasCheckOffer =
    options.kind === "act" &&
    (response.check !== undefined ||
      options.regeneration?.copiedCheck != null ||
      options.regeneration?.copiedActRoll != null);
  const actLeavesPausedCheck =
    options.kind === "act" &&
    ((response.check !== undefined && !isInstantOffer(response.check)) ||
      options.regeneration?.copiedCheck != null);
  const ignoreMainClose = actLeavesPausedCheck || options.kind === "back_off";
  // A conclusion approach direction starting from turned can settle the main
  // thread on its own turn. Early closes at open or at ordinary turned keep the
  // beta.12 handling below.
  const startsFinale =
    direction !== null &&
    direction.kind === "main_beat" &&
    direction.beat === "conclusion" &&
    currentMainId !== null &&
    direction.threadId === currentMainId &&
    mainStageBeforeRecords === "turned";
  let closedMainId: string | null = null;
  let mainClosedByWorldResolves = false;
  let worldResolvesPlayerChoice = false;
  let playerFinaleChoice: string | null = null;
  let mainClosedByPlayer = false;
  let mainCloseHow: string | null = null;
  let mainCloseIgnored = false;

  let progressedIds: Set<string> = new Set<string>();
  if (options.kind === "opening") {
    if (!recordsFailed) {
      const advanced = cleanThreadList(response.changes.threads.advanced, "records.advanced");
      const main = plan.threads[0];
      for (const id of advanced) {
        if (main !== undefined && id === main.id) {
          operations.threads.advanced = [main.id];
          createFallbackLead([main]);
        } else {
          dropModelItem("records.advanced", "Opening progress affects only the main thread.");
        }
      }
    }
    plan.idleActs = 0;
    plan.lastReplanAttemptStoryPoint = null;
  } else {
    const advancedRaw = recordsFailed
      ? []
      : cleanThreadList(response.changes.threads.advanced, "records.advanced");
    let closedRaw = recordsFailed
      ? []
      : cleanThreadList(response.changes.threads.closed, "records.closedThreads");
    // Early Records closes of the main thread: at open the close is ignored;
    // at turned without the conclusion approach the close is ignored and the
    // conclusion becomes due on the next eligible main push. On the conclusion
    // approach turn (startsFinale) and at finale the close applies as usual,
    // except on a Back off or an act that leaves a paused check pending.
    if (currentMainId !== null && closedRaw.includes(currentMainId)) {
      if (mainStageBeforeRecords === "open") {
        closedRaw = closedRaw.filter((id) => id !== currentMainId);
        notices.push(
          makeNotice(
            NOTICE_CODES.mainCloseIgnored,
            "records.closedThreads",
            "Records closed the main thread before its turn. The close was ignored.",
          ),
        );
      } else if (mainStageBeforeRecords === "turned" && !startsFinale) {
        closedRaw = closedRaw.filter((id) => id !== currentMainId);
        plan.mainConclusionDue = true;
        notices.push(
          makeNotice(
            NOTICE_CODES.mainConclusionDue,
            "records.closedThreads",
            "Records closed the main thread at the turn. The conclusion is due on the next main beat.",
          ),
        );
      } else if (ignoreMainClose) {
        closedRaw = closedRaw.filter((id) => id !== currentMainId);
        mainCloseIgnored = true;
      }
    }
    let terminalClosed = plan.threads
      .filter((thread) => {
        const linked = quests.filter((quest) => quest.threadId === thread.id);
        if (linked.length === 0 || !linked.every((quest) => isClosedQuestStatus(quest.status))) {
          return false;
        }
        if (currentMainId !== null && thread.id === currentMainId) {
          if (parentMainId !== currentMainId || (parentMainStage !== "finale" && !startsFinale)) {
            return false;
          }
          // A main terminal close needs a linked quest that closed in this turn;
          // quests closed in earlier turns do not close the main thread.
          return linked.some((quest) => {
            const before = parent.quests.find((entry) => entry.id === quest.id);
            return before === undefined || !isClosedQuestStatus(before.status);
          });
        }
        return true;
      })
      .map((thread) => thread.id);
    if (ignoreMainClose && currentMainId !== null && terminalClosed.includes(currentMainId)) {
      terminalClosed = terminalClosed.filter((id) => id !== currentMainId);
      mainCloseIgnored = true;
    }
    if (mainCloseIgnored) {
      notices.push(
        makeNotice(
          NOTICE_CODES.mainCloseIgnored,
          "records.closedThreads",
          actLeavesPausedCheck
            ? "Records closed the main thread while a check is pending. The close was ignored."
            : "Records closed the main thread on a Back off. The close was ignored.",
        ),
      );
    }
    // Records may not close side threads directly. A side thread closes only
    // through its terminal linked quests, the opening carve-out, or a Replan.
    const ignoredSides = closedRaw.filter((id) => id !== currentMainId && !terminalClosed.includes(id));
    closedRaw = closedRaw.filter((id) => id === currentMainId);
    if (ignoredSides.length > 0) {
      notices.push(
        makeNotice(
          NOTICE_CODES.sideCloseIgnored,
          "records.closedThreads",
          "Records closed a side thread. The close was ignored.",
        ),
      );
    }
    const worldResolvesTarget =
      direction?.kind === "world_resolves" && currentMainId !== null && direction.threadId === currentMainId;
    // On a due world_resolves turn, only an explicit main close with a non-empty
    // finaleHow counts as the player's choice. Back off and paused-check closes
    // were already removed from closedRaw above. A terminal-only close, an
    // explicit close without finaleHow, or no close stays a world close.
    playerFinaleChoice =
      worldResolvesTarget && !ignoreMainClose && closedRaw.includes(currentMainId as string)
        ? finaleChoiceFromResponse(response)
        : null;
    worldResolvesPlayerChoice = playerFinaleChoice !== null;
    const worldResolvesClosed =
      worldResolvesTarget && !worldResolvesPlayerChoice && currentMainId !== null ? [currentMainId] : [];
    if (worldResolvesClosed.length > 0) {
      notices.push(
        makeNotice(
          NOTICE_CODES.worldResolves,
          "plan.threads",
          "The world resolved the main thread without the player character.",
        ),
      );
    }
    const closedOrder: string[] = [];
    for (const id of [...closedRaw, ...terminalClosed, ...worldResolvesClosed]) {
      if (!closedOrder.includes(id)) closedOrder.push(id);
    }
    const closedSet = new Set(closedOrder);
    if (currentMainId !== null && closedSet.has(currentMainId)) {
      closedMainId = currentMainId;
      plan.mainVacant = true;
    }
    mainClosedByWorldResolves = worldResolvesClosed.length > 0;
    mainClosedByPlayer =
      closedMainId !== null &&
      !mainClosedByWorldResolves &&
      (closedRaw.includes(currentMainId as string) || terminalClosed.includes(currentMainId as string));
    const mainClosedExplicitly = closedMainId !== null && closedRaw.includes(closedMainId);
    mainCloseHow = worldResolvesPlayerChoice
      ? playerFinaleChoice
      : !mainClosedByPlayer
        ? null
        : mainClosedExplicitly
          ? closeHowFromResponse(response)
          : closeHowFromFinaleHow(response);
    for (const id of closedOrder) {
      if (!operations.threads.closed.includes(id)) operations.threads.closed.push(id);
      plan.threads = plan.threads.filter((thread) => thread.id !== id);
      // The closed main keeps its quest links until the chapter end so its
      // clue facts can be found and closed at the real chapter end, including
      // after a pending-check deferral.
      if (id !== closedMainId) {
        unlinkQuestsFromThread(id, "A quest link to a closed thread was removed.");
      }
    }
    const survivingAdvanced = advancedRaw.filter(
      (id) => !closedSet.has(id) && plan.threads.some((thread) => thread.id === id),
    );
    operations.threads.advanced = survivingAdvanced;
    progressedIds = new Set(survivingAdvanced);
    if (!recordsFailed && questBackstop) {
      for (const id of questProgressThreadIds) {
        if (plan.threads.some((thread) => thread.id === id)) progressedIds.add(id);
      }
    }
    for (const thread of plan.threads) {
      if (!progressedIds.has(thread.id)) continue;
      thread.lastProgressStoryPoint = storyPoint;
      thread.lastProgressAct = currentActCount;
      thread.pushes = 0;
      thread.inPlay = true;
    }
    // Direction effects are code-owned and apply even when Records failed.
    if (direction !== null) {
      if (direction.kind === "pressure_trigger") {
        const pressure = pressures.find((entry) => entry.id === direction.pressureId);
        if (pressure && pressure.status === "triggered") pressure.triggerShown = true;
      } else if (direction.kind === "closing") {
        plan.closingDirectionAct = currentActCount;
        plan.finaleIdleActs = 0;
      } else if (direction.kind === "main_beat") {
        const thread = plan.threads.find((entry) => entry.id === direction.threadId);
        if (thread) {
          thread.inPlay = true;
          thread.pushes = 0;
          thread.lastPushAct = currentActCount;
          thread.stageAct = currentActCount;
          if (direction.beat === "turn") {
            thread.stage = "turned";
          } else {
            thread.stage = "finale";
            thread.conclusionDeliveredAct = currentActCount;
            plan.mainConclusionDue = false;
          }
        }
      }
    }
    if (direction?.kind === "push") {
      applyPushEffect(direction.threadId, progressedIds);
    }
    // Consecutive idle fresh acts after the closing direction. A Records
    // failure, a check-offer act, a Roll, or a Back off leaves the count
    // unchanged. Recorded main-thread progress resets it. NPC presence is not
    // progress.
    const mainLiveAfter = plan.mainVacant ? null : (plan.threads[0] ?? null);
    if (closedMainId !== null) {
      plan.finaleIdleActs = 0;
    } else if (
      options.kind === "act" &&
      !recordsFailed &&
      parent.plan.closingDirectionAct !== 0 &&
      parentMain !== null &&
      parentMainStage === "finale" &&
      !parent.plan.mainVacant &&
      !actHasCheckOffer &&
      deliveredMove === null &&
      mainLiveAfter !== null
    ) {
      const mainProgress =
        progressedIds.has(mainLiveAfter.id) || (currentMainId !== null && progressedIds.has(currentMainId));
      if (mainProgress) {
        plan.finaleIdleActs = 0;
      } else {
        plan.finaleIdleActs = Math.min(4, parent.plan.finaleIdleActs + 1) as 0 | 1 | 2 | 3 | 4;
      }
    }
    const acceptedProgress = survivingAdvanced.length > 0 || (!recordsFailed && questBackstop);
    if (options.kind === "act") {
      if (acceptedProgress) plan.idleActs = 0;
      else if (pushDelivered) plan.idleActs = 0;
      else plan.idleActs = Math.min(3, parent.plan.idleActs + 1) as 0 | 1 | 2 | 3;
    } else if (acceptedProgress) {
      plan.idleActs = 0;
    } else if (pushDelivered) {
      plan.idleActs = 0;
    } else {
      plan.idleActs = parent.plan.idleActs;
    }
    if (survivingAdvanced.length > 0) createFallbackLead(plan.threads);
    // A cold main resets pushes without a Replan or a beat.
    if (!plan.mainVacant) {
      const main = plan.threads[0];
      if (main && main.pushes >= rules.direction.pushesBeforeCold) main.pushes = 0;
    }
    if (closedMainId !== null) {
      plan.mainConclusionDue = false;
      plan.finaleIdleActs = 0;
    }
  }

  // Scene fact lifetime: model closes already applied; newScene closes active
  // parent scene-scoped facts (scene kind and clues without a valid NPC or
  // quest link); numeric-ID cap closes oldest active scene-scoped facts to 8.
  // Records failure skips newScene but still enforces the cap.
  const closedSceneFactIds: string[] = [];
  const closeSceneFact = (fact: WorldFact, reason: "scene_change" | "scene_cap"): void => {
    if (fact.status !== "active") return;
    fact.status = "closed";
    operations.facts.push({ op: "close", id: fact.id, reason });
    closedSceneFactIds.push(fact.id);
  };
  if (newSceneApplied) {
    for (const fact of facts) {
      if (parentFactIds.has(fact.id) && fact.status === "active" && sceneScoped(fact)) {
        closeSceneFact(fact, "scene_change");
      }
    }
  }
  if (activeSceneFactCount() > rules.caps.sceneFacts) {
    const activeScene = facts
      .filter((fact) => fact.status === "active" && sceneScoped(fact))
      .sort((left, right) => numericFactId(left.id) - numericFactId(right.id));
    const excess = activeScene.length - rules.caps.sceneFacts;
    for (let index = 0; index < excess; index += 1) {
      const fact = activeScene[index];
      if (fact) closeSceneFact(fact, "scene_cap");
    }
  }
  if (closedSceneFactIds.length > 0) {
    notices.push(
      makeNotice(
        NOTICE_CODES.sceneFactsClosed,
        "facts",
        `Closed ${closedSceneFactIds.length} scene fact${closedSceneFactIds.length === 1 ? "" : "s"} automatically.`,
      ),
    );
  }
  if (options.kind === "opening" && recordsFailed && scene.location.trim().length === 0) {
    scene = {
      location: parent.scene.location.trim().length > 0 ? parent.scene.location : "Location not recorded",
      presentIds: [...parent.scene.presentIds],
    };
  }
  void newFactIds;
  void pressureMoveFor;

  // The delivered move is resolved after record and check effects apply.
  let moveResolution: TurnMove | null = null;
  if (options.kind !== "opening") {
    moveResolution = resolveDeliveredMoveEffect({
      state: effectState,
      delivered: deliveredMove,
      usedComplication: recordsFailed ? false : response.usedComplication,
      ...(options.regeneration ? { regeneration: options.regeneration } : {}),
      storyPoint,
      rules,
    });
  }

  // An offering act checks its optional pressure link after record operations.
  let pendingCheck: PendingCheck | null = null;
  if (options.kind === "act" && options.regeneration) {
    const copied = options.regeneration.copiedCheck ?? null;
    if (copied !== null) {
      pendingCheck = {
        id: copied.id,
        rulesVersion: copied.rulesVersion,
        storyPoint: copied.storyPoint,
        offer: cloneCheckOffer(copied.offer),
        result: cloneCheckResult(copied.result),
      };
      resolvedOffer = cloneCheckOffer(pendingCheck.offer);
    }
  } else if (options.kind === "act" && response.check && !instantOfferResolved) {
    const offer = resolveOfferPressureLink(cloneCheckOffer(response.check));
    const checkId = checkIdFor(storyPoint, options.rngKey);
    const result = rollCheck({
      seed: options.seed as string,
      checkId,
      offer,
      sha256: options.sha256 as CheckSha256,
    });
    pendingCheck = { id: checkId, rulesVersion, storyPoint, offer, result };
    resolvedOffer = offer;
  }

  let chapterEndValue: number | null = null;
  let chapterChoice: string | null = null;
  if (options.kind !== "opening") {
    const mainClosedThisTurn = closedMainId !== null;
    const pendingChapterFromParent = parent.plan.pendingChapterEnd;
    if (mainClosedThisTurn) plan.mainVacant = true;
    let endChapter = false;
    if (mainClosedThisTurn) {
      if (pendingCheck !== null) {
        plan.pendingChapterEnd = closedMainId;
        plan.closeHow = mainCloseHow;
      } else if (mainClosedByWorldResolves || worldResolvesPlayerChoice) {
        // Both world_resolves branches end the chapter on this turn. The reply
        // already carries the aftermath suffix, so neither sets a pending end.
        plan.pendingChapterEnd = null;
        plan.closeHow = null;
        chapterChoice = worldResolvesPlayerChoice ? playerFinaleChoice : null;
        endChapter = true;
      } else if (mainClosedByPlayer) {
        plan.pendingChapterEnd = closedMainId;
        plan.closeHow = mainCloseHow;
      } else {
        endChapter = true;
      }
    } else if (
      pendingChapterFromParent !== null &&
      pendingCheck === null &&
      (direction?.kind === "aftermath" ||
        options.kind === "roll" ||
        options.kind === "back_off" ||
        (options.kind === "act" &&
          (response.check !== undefined || options.regeneration?.copiedActRoll != null)))
    ) {
      endChapter = true;
    }
    if (endChapter) {
      const closingMainId = mainClosedThisTurn ? closedMainId : pendingChapterFromParent;
      chapterEndValue = plan.chapter;
      plan.chapter = plan.chapter + 1;
      plan.pendingChapterEnd = null;
      plan.closeHow = null;
      plan.mainVacant = true;
      plan.lastReplanAttemptStoryPoint = null;
      let closedClues = 0;
      if (closingMainId !== null) {
        const linkedQuestIds = new Set(
          quests.filter((quest) => quest.threadId === closingMainId).map((quest) => quest.id),
        );
        if (linkedQuestIds.size > 0) {
          for (const fact of facts) {
            if (
              fact.status === "active" &&
              fact.kind === "clue" &&
              fact.aboutId !== undefined &&
              linkedQuestIds.has(fact.aboutId)
            ) {
              fact.status = "closed";
              operations.facts.push({ op: "close", id: fact.id, reason: "chapter_end" });
              closedClues += 1;
            }
          }
          unlinkQuestsFromThread(closingMainId, "A quest link to a closed thread was removed.");
        }
      }
      // Keep the newest lasting clues when the chapter ends, even when no quest
      // links to the closed main thread. Scene-scoped clues are not counted.
      const lastingClues = facts
        .filter((fact) => fact.status === "active" && fact.kind === "clue" && !sceneScoped(fact))
        .sort((left, right) => numericFactId(left.id) - numericFactId(right.id));
      const excessClues = lastingClues.length - rules.caps.carriedClues;
      for (let index = 0; index < excessClues; index += 1) {
        const fact = lastingClues[index];
        if (fact === undefined) continue;
        fact.status = "closed";
        operations.facts.push({ op: "close", id: fact.id, reason: "chapter_end" });
        closedClues += 1;
      }
      if (closedClues > 0) {
        notices.push(
          makeNotice(
            NOTICE_CODES.chapterFactsClosed,
            "facts",
            `Closed ${closedClues} clue facts at the chapter end.`,
          ),
        );
      }
      for (const pressure of pressures) {
        const recordsDormant = pressure.status === "dormant" && pressure.recordsDormantAct !== null;
        if (pressure.status !== "active" && pressure.status !== "triggered" && !recordsDormant) continue;
        pressure.status = "resolved";
        pressure.recordsDormantAct = null;
        operations.pressures.push({
          op: "update",
          id: pressure.id,
          changes: { status: "resolved" },
        });
      }
      if (effectState.pendingMove !== null) {
        const droppedMove = effectState.pendingMove;
        effectState.pendingMove = null;
        if (
          moveResolution !== null &&
          moveResolution.id === droppedMove.id &&
          (moveResolution.outcome === "deferred" || moveResolution.outcome === "missing")
        ) {
          // The pressure is over, so the unresolved move is superseded rather
          // than left pending. This matches stored move validation.
          moveResolution = { ...moveResolution, outcome: "superseded" };
        }
        notices.push(
          makeNotice(
            NOTICE_CODES.chapterPendingMoveDropped,
            "pendingMove",
            "The pending pressure move was dropped because the chapter ended.",
          ),
        );
      }
    }
  }

  if (direction?.kind === "due") {
    if (direction.recordKind === "fact") {
      const record = facts.find((entry) => entry.id === direction.recordId);
      if (record) record.dueShownStoryPoint = storyPoint;
    } else if (!rescheduledDueQuestIds.has(direction.recordId)) {
      const record = quests.find((entry) => entry.id === direction.recordId);
      if (record) record.dueShownStoryPoint = storyPoint;
    }
  }

  // Apply automatic quest abandonment for thread closes. Records operations
  // have already applied, so an explicit terminal status from Records on the
  // same Turn wins and is never overwritten here.
  for (const questId of threadCloseAbandonments) {
    const quest = quests.find((entry) => entry.id === questId);
    if (!quest || !isOpenQuestStatus(quest.status)) continue;
    quest.status = "abandoned";
    operations.quests.push({
      op: "update",
      id: quest.id,
      changes: { status: "abandoned" },
    });
    notices.push(
      makeNotice(
        NOTICE_CODES.threadClosed,
        `quests.${quest.id}`,
        "A quest linked to a closed thread was left unfinished.",
      ),
    );
  }

  if (options.kind === "opening" && scene.location.trim().length === 0) {
    return {
      ok: false,
      code: FAILURE_CODES.incompleteOpening,
      failureCodes: ["no_scene_location"],
      notices: boundNotices(notices),
      issues: [],
      reducerIssues,
    };
  }

  const candidate: WorldSnapshot = {
    schemaVersion: WORLD_SCHEMA_VERSION,
    rulesVersion,
    storyPoint,
    rngKey: options.rngKey,
    counters,
    plan,
    npcs,
    quests,
    pressures,
    facts,
    scene,
    time,
    pendingCheck,
    pendingMove: effectState.pendingMove,
    carriedEvents: effectState.carriedEvents,
    causeLog: effectState.causeLog,
  };

  const validation = validateWorldSnapshot(candidate, { enforceBudget: false });
  if (!validation.ok) {
    const capFailure = validation.errors.some((entry) => entry.code.endsWith(".cap"));
    return {
      ok: false,
      code: capFailure ? FAILURE_CODES.snapshotOverCap : FAILURE_CODES.invalidInput,
      failureCodes: validation.errors.map((entry) => entry.code),
      notices: boundNotices(notices),
      issues: validation.errors,
      reducerIssues,
    };
  }
  const fitted = fitSnapshotToBudget(
    validation.value,
    rules.budgets.snapshotCharacters,
    recordIdsIn(operations),
  );
  if (!fitted.ok) {
    return {
      ok: false,
      code: FAILURE_CODES.snapshotOverBudget,
      failureCodes: ["snapshot.too_large"],
      notices: boundNotices(notices),
      issues: [issue("", "snapshot.too_large", "The snapshot exceeds the character budget.")],
      reducerIssues,
    };
  }

  return {
    ok: true,
    snapshot: fitted.snapshot,
    operations,
    notices: boundNotices(notices),
    reducerIssues,
    move: moveResolution,
    chapterEnd: chapterEndValue,
    chapterChoice,
    roll: instantActRoll,
    resolvedOffer,
  };
}
