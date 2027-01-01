export const PLAYER_REF = "player";

// Player actions in the 0.3 pipeline are Say and Do. The Check decision step
// decides whether the action needs a roll.
export const ACT_ACTION_KINDS = ["say", "do"] as const;
export type ActActionKind = (typeof ACT_ACTION_KINDS)[number];
export const TURN_ACT_ACTION_KINDS = ACT_ACTION_KINDS;
export type TurnActActionKind = ActActionKind;

export const SUGGESTION_KINDS = ["say", "do"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export interface TurnSuggestion {
  kind: SuggestionKind;
  text: string;
}

// Stored world-move acknowledgements. A Turn uses shown (complication used)
// or deferred (not used).
export const MOVE_ACK_OUTCOMES = ["shown", "deferred"] as const;
export type MoveAckOutcome = (typeof MOVE_ACK_OUTCOMES)[number];

export const QUEST_KINDS = ["main", "side", "personal"] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];

export const QUEST_STATUSES = ["offered", "active", "resolved", "failed", "abandoned"] as const;
export type QuestStatus = (typeof QUEST_STATUSES)[number];

// One shared player-facing label for quest statuses. Every stored `abandoned`
// status reads as "Left unfinished" on player surfaces, whether the quest was
// closed automatically when its thread closed or abandoned through another
// path. The wording never suggests the player gave up. GM and raw views may
// show the stored status instead.
export function playerQuestStatusLabel(status: string): string {
  switch (status) {
    case "offered":
      return "Offered";
    case "active":
      return "Active";
    case "resolved":
      return "Resolved";
    case "failed":
      return "Failed";
    case "abandoned":
      return "Left unfinished";
    default:
      return status;
  }
}

// NPC status holds a short free-text note. Only these explicit non-active
// values mark a person inactive. A person with any other status text stays
// active.
export const NPC_INACTIVE_STATUSES = ["inactive", "gone", "closed"] as const;

export const PRESSURE_STATUSES = ["active", "resolved", "dormant"] as const;
export type PressureStatus = (typeof PRESSURE_STATUSES)[number];

export const FACT_KINDS = ["promise", "debt", "injury", "condition", "possession", "clue", "scene"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const RAW_OUTPUT_ATTEMPTS = ["first", "repair"] as const;
export type RawOutputAttempt = (typeof RAW_OUTPUT_ATTEMPTS)[number];

// GM-only raw model output cap. Each stored attempt holds at most 8000 Unicode
// code points including the truncation marker. Longer output keeps the first
// code points that fit before the marker and appends the marker text.
export const RAW_OUTPUT_LIMITS = Object.freeze({
  maxCodePoints: 8000,
  attemptsMax: 2,
  marker: "\n[Raw model output truncated.]",
});

export const PITCH_LIMITS = Object.freeze({
  partMax: 600,
  renderedMax: 2000,
  directionsMin: 2,
  directionsMax: 3,
  previousRenderedMax: 2000,
  previousPitchCut: 300,
  feedbackMax: 2000,
  feedbackCut: 500,
});

// Bound for the Campaign pitch history list in canonical JSON characters.
// There is no entry count cap; one size rule applies.
export const PITCH_HISTORY_LIMITS = Object.freeze({
  charactersMax: 262144,
});

// Shared bounds for the Progress turnAnnotations collection. The note limit
// counts Unicode code points. The collection bound counts canonical JSON
// UTF-16 units across every record and both optional parts.
export const TURN_ANNOTATION_LIMITS = Object.freeze({
  noteCodePointsMax: 500,
  charactersMax: 262144,
});

// Speaker labels bounds. The output cap reserves reply room for one line per
// marked quote. The system cap is a separate constant on purpose: the speaker
// system text is pinned against it in tests and is deliberately not part of
// PROMPT_SYSTEM_CAPS. The named-near radius is the proximity window, in UTF-16
// units, that tags a named candidate as near a quote span. The transient map
// bounds keep in-memory per-Turn view state bounded on long campaigns and cap
// how many campaigns hold that state at once.
export const SPEAKER_LABEL_LIMITS = Object.freeze({
  outputTokenCap: 1024,
  candidateNameCodePointsMax: 80,
  systemCapUtf16: 1000,
  modelTimeoutMs: 25000,
  namedNearRadiusUtf16: 400,
  transientEntriesMaxPerCampaign: 64,
  transientCampaignsMax: 64,
});

export const PROBE_LIMITS = Object.freeze({
  recapMax: 300,
  closeHowMax: 200,
  proseMax: 12000,
  suggestionsMax: 3,
  suggestionTextMax: 240,
  checkCountMin: 1,
  checkCountMax: 12,
  checkSidesMin: 2,
  checkSidesMax: 100,
  // Stake, onMiss, back-off, and check decision text use at most 500 Unicode code points.
  checkTextMax: 500,
  moveIdMax: 120,
  opsPerKindMax: 4,
  opsTotalMax: 12,
  nameMax: 80,
  roleMax: 120,
  summaryMax: 600,
  appearanceMax: 600,
  speechMax: 200,
  wantMax: 300,
  nextActionMax: 300,
  statusMax: 120,
  learnedMax: 120,
  knowsMax: 8,
  questTitleMax: 120,
  objectiveMax: 300,
  stakesMax: 300,
  goalMax: 300,
  nextMoveMax: 300,
  signMax: 300,
  consequenceMax: 400,
  factTextMax: 300,
  sceneLocationMax: 200,
  scenePresentMax: 12,
  involvedMax: 8,
  refMax: 200,
  actionTextMax: 2000,
  planHookMax: 400,
  chapterHookMax: 600,
  planOpeningMax: 400,
  threadTitleMax: 120,
  threadLeadMax: 300,
  threadContactMax: 120,
  threadSecretMax: 400,
  threadTurnMax: 300,
  threadConclusionMax: 300,
  castMax: 3,
  castNameMax: 60,
  castReasonMax: 200,
  pressureMoves: 4,
  pressureMoveMax: 300,
});

// NPC and quest text field limits in code points. Validation, corrections,
// and client field descriptors read these maps; key lists derive from them.
// `learned` is an operation input rather than an NPC field, so its limit stays
// on PROBE_LIMITS.learnedMax.
export const NPC_TEXT_LIMITS = Object.freeze({
  name: PROBE_LIMITS.nameMax,
  role: PROBE_LIMITS.roleMax,
  summary: PROBE_LIMITS.summaryMax,
  appearance: PROBE_LIMITS.appearanceMax,
  speech: PROBE_LIMITS.speechMax,
  want: PROBE_LIMITS.wantMax,
  nextAction: PROBE_LIMITS.nextActionMax,
  status: PROBE_LIMITS.statusMax,
});
export type NpcTextField = keyof typeof NPC_TEXT_LIMITS;
export const NPC_TEXT_FIELDS: readonly NpcTextField[] = Object.freeze(
  Object.keys(NPC_TEXT_LIMITS) as NpcTextField[],
);

export const QUEST_TEXT_LIMITS = Object.freeze({
  title: PROBE_LIMITS.questTitleMax,
  objective: PROBE_LIMITS.objectiveMax,
  stakes: PROBE_LIMITS.stakesMax,
});
export type QuestTextField = keyof typeof QUEST_TEXT_LIMITS;
export const QUEST_TEXT_FIELDS: readonly QuestTextField[] = Object.freeze(
  Object.keys(QUEST_TEXT_LIMITS) as QuestTextField[],
);

export const PROTECTED_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "ids",
  "clock",
  "clocks",
  "clockMax",
  "segments",
  "filled",
  "cadence",
  "turnClock",
  "roll",
  "rolls",
  "dice",
  "total",
  "result",
  "band",
  "seed",
  "rngKey",
  "versionKey",
  "characterId",
  "requestId",
  "requestHash",
  "turnId",
  "campaignId",
  "parentId",
  "storyPoint",
  "lastMoveStoryPoint",
  "nudgedStoryPoint",
  "recordsDormantAct",
  "pendingMove",
  "deliveries",
  "carriedEvents",
  "causeLog",
  "origin",
  "reason",
  "threadId",
  "threads",
  "advanced",
  "closedThreads",
  "plan",
  "hook",
  "moves",
  "pushes",
  "inPlay",
  "lastProgressStoryPoint",
  "lastProgressAct",
  "addedAct",
  "turn",
  "conclusion",
  "stage",
  "stageAct",
  "lastPushAct",
  "conclusionDeliveredAct",
  "triggerShown",
  "chapter",
  "chapterStartAct",
  "mainVacant",
  "pendingChapterEnd",
  "closeHow",
  "closingDirectionAct",
  "finaleIdleActs",
  "mainConclusionDue",
  "direction",
  "chapterEnd",
  "chapterReplanCopy",
  "idleActs",
  "actCount",
  "lastReplanAttemptStoryPoint",
  "planOutputExhaustedAct",
  "planCall",
  "push",
  "promptCharacters",
  "promptTokenBudget",
  "promptCuts",
]);

export const RECORD_ID_PATTERN = /^(?:npc|quest|pressure|fact):(?:0|[1-9]\d{0,5})$/u;
export const NPC_ID_PATTERN = /^npc:(?:0|[1-9]\d{0,5})$/u;
export const QUEST_ID_PATTERN = /^quest:(?:0|[1-9]\d{0,5})$/u;
export const PRESSURE_ID_PATTERN = /^pressure:(?:0|[1-9]\d{0,5})$/u;
export const FACT_ID_PATTERN = /^fact:(?:0|[1-9]\d{0,5})$/u;
export const LOCAL_REF_PATTERN = /^new:(?:npc|quest|pressure):(?:0|[1-9]\d{0,5})$/u;

// Per-kind local reference patterns for response dispatch.
export const LOCAL_REF_PATTERNS: Record<"npc" | "quest" | "pressure", RegExp> = {
  npc: /^new:npc:(?:0|[1-9]\d{0,5})$/u,
  quest: /^new:quest:(?:0|[1-9]\d{0,5})$/u,
  pressure: /^new:pressure:(?:0|[1-9]\d{0,5})$/u,
};
export const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/u;
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
export const RNG_KEY_PATTERN = /^[0-9a-f]{32}$/u;
export const MOVE_ID_PATTERN = /^move:[1-9]\d{0,9}:pressure:(?:0|[1-9]\d{0,5})$/u;
export const THREAD_ID_PATTERN = /^thread:(?:[1-9]\d{0,5})$/u;

// Bare numeric ids stay inside the six-digit record id space.
export const BARE_NUMERIC_ID_MAX = 999_999;
export const BARE_NUMERIC_THREAD_ID_PATTERN = /^[1-9]\d{0,5}$/u;

// A bare numeric id is an integer within the record id space, at or above min.
export function bareNumericId(value: unknown, min: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > BARE_NUMERIC_ID_MAX) {
    return null;
  }
  return value;
}
