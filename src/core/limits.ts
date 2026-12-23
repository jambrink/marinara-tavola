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
  partMax: 400,
  renderedMax: 1200,
  directionsMin: 2,
  directionsMax: 3,
  previousRenderedMax: 1200,
  previousPitchCut: 300,
  feedbackMax: 2000,
  feedbackCut: 500,
});

// Bound for the Campaign pitch history list in canonical JSON characters.
// There is no entry count cap; one size rule applies.
export const PITCH_HISTORY_LIMITS = Object.freeze({
  charactersMax: 262144,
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
  // Stake, onMiss, back-off, and check decision text use at most 300 Unicode code points.
  checkTextMax: 300,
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
  pitchMax: 1200,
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
export const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/u;
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
export const RNG_KEY_PATTERN = /^[0-9a-f]{32}$/u;
export const MOVE_ID_PATTERN = /^move:[1-9]\d{0,9}:pressure:(?:0|[1-9]\d{0,5})$/u;
export const THREAD_ID_PATTERN = /^thread:(?:[1-9]\d{0,5})$/u;
