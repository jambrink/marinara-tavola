// Deterministic OpenAI-compatible provider for the stock-Engine platform proof.
// It serves POST /v1/chat/completions and GET /v1/models on loopback and picks a
// canned reply from the current resolution instruction or the last scripted
// marker in the prompt. It uses Node http only and keeps no prompt text in its
// call log, only small structured prompt signals (parsed roll summaries,
// revealed dice blocks, and check ids).

import { createServer } from "node:http";

export const SCRIPTED_MODEL_ID = "tavola-scripted";

export const SCRIPTED_MARKERS = Object.freeze({
  opening: "[tavola-scripted:opening]",
  delay: "[tavola-scripted:delay]",
  invalid: "[tavola-scripted:invalid]",
  act1: "[tavola-scripted:act1]",
  act2: "[tavola-scripted:act2]",
  tryRoll: "[tavola-scripted:try-roll]",
  tryBackOff: "[tavola-scripted:try-back-off]",
  worldNudge: "[tavola-scripted:world-nudge]",
  worldDefer: "[tavola-scripted:world-defer]",
  worldShow: "[tavola-scripted:world-show]",
  worldTrigger: "[tavola-scripted:world-trigger]",
  historyTry: "[tavola-scripted:history-try]",
  historyFresh: "[tavola-scripted:history-fresh]",
});

const SCRIPTED_SCENARIOS = new Set([
  "opening",
  "delay",
  "invalid",
  "act1",
  "act2",
  "tryRoll",
  "rollMiss",
  "tryBackOff",
  "backOff",
  "worldNudge",
  "worldDefer",
  "worldShow",
  "worldTrigger",
  "historyTry",
  "historyRegenerate",
  "historyFresh",
]);

// Try, world move, and history markers use hyphens in prompt text so they read as words.
const SCRIPTED_MARKER_ALIASES = new Map([
  ["try-roll", "tryRoll"],
  ["try-back-off", "tryBackOff"],
  ["world-nudge", "worldNudge"],
  ["world-defer", "worldDefer"],
  ["world-show", "worldShow"],
  ["world-trigger", "worldTrigger"],
  ["history-try", "historyTry"],
  ["history-fresh", "historyFresh"],
]);

const VALID_OPENING_RESPONSE = {
  beats: [
    {
      kind: "narration",
      text: "Fog rolls over the harbor while the tide gauge climbs past the morning mark.",
      expression: 7,
    },
    {
      kind: "dialogue",
      speaker: "Nerissa Vale",
      text: "The lantern tower went dark an hour ago. Nobody has come back down the stair.",
    },
    {
      kind: "narration",
      text: "A bell buoy rings once beyond the breakwater, then falls silent.",
    },
    {
      kind: "dialogue",
      speaker: "Bram Ostrin",
      text: "If the lock gate stays open, the lower streets will be under water by dusk.",
    },
  ],
  recap:
    "At the fogbound harbor, the warden and the lock keeper ask the player to reach the dark lantern tower before the tide floods the lower streets.",
  choices: [
    { kind: "say", text: "Ask Nerissa what she saw at the tower." },
    { kind: "do", text: "Check the harbor tide gauge and the mooring ropes." },
    { kind: "try", text: "Cross the swaying pier to the lantern tower stair." },
  ],
  changes: {
    npcs: [
      {
        op: "create",
        ref: "new:npc:0",
        name: "Nerissa Vale",
        role: "Harbor Warden",
        summary: "Keeps the harbor log and watches the lantern tower.",
        want: "Find out why the tower light failed.",
        nextAction: "Check the harbor bell for a response.",
      },
      {
        op: "create",
        ref: "new:npc:1",
        name: "Bram Ostrin",
        role: "Lock Keeper",
        summary: "Operates the sea lock gates and knows the tide tables.",
        want: "Close the lock before the evening surge.",
        nextAction: "Walk to the lock house and inspect the gate chain.",
      },
      {
        op: "create",
        ref: "new:npc:2",
        name: "Tessa Quill",
        role: "Ferry Pilot",
        summary: "Owns the last dry ferry on the harbor wall.",
        want: "Keep the ferry clear of the rising water.",
        nextAction: "Tie the ferry to the stone bollard.",
      },
    ],
    pressures: [
      {
        op: "create",
        ref: "new:pressure:0",
        name: "The Rising Tide",
        goal: "Flood the lower harbor streets before dusk.",
        nextMove: "The water reaches the market steps.",
        sign: "Water spills over the quay stones.",
        consequence: "The lower streets close and the harbor is cut off.",
        actor: "new:npc:1",
      },
      {
        op: "create",
        ref: "new:pressure:1",
        name: "The Dark Tower",
        goal: "Keep the lantern tower dark until the smugglers finish unloading.",
        nextMove: "A cloaked figure climbs the tower stair.",
        sign: "A dim hooded lantern moves behind the tower window.",
        consequence: "The smugglers clear the tower and vanish into the fog.",
        actor: "new:npc:0",
      },
      {
        op: "create",
        ref: "new:pressure:2",
        name: "The Missing Ferry",
        goal: "Take the ferry out before the warden impounds it.",
        nextMove: "Tessa loosens the ferry mooring line.",
        sign: "The ferry rope slips loose from the bollard.",
        consequence: "The ferry leaves the harbor and strands the player on the quay.",
        actor: "new:npc:2",
      },
    ],
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Light the Lantern Tower",
        kind: "main",
        objective: "Reach the lantern tower and restore its signal before dusk.",
        stakes: "The lower harbor streets flood and ships strike the breakwater.",
        giver: "new:npc:0",
        involved: ["new:npc:0", "new:npc:1"],
        pressureId: "new:pressure:0",
      },
    ],
    facts: [
      {
        op: "add",
        text: "Nerissa saw a dim hooded lantern in the dark tower window.",
        kind: "revelation",
        about: "new:npc:0",
      },
      {
        op: "add",
        text: "The player carries a brass harbor key from the ferry pilot.",
        kind: "possession",
        about: "player",
      },
    ],
    scene: {
      location: "The Lantern Tide harbor at low moon",
      present: ["new:npc:0", "new:npc:1", "new:npc:2", "player"],
    },
  },
};

// Act 1 mixes accepted changes with recoverable mistakes:
// - update npc:1 and quest:1
// - create new:npc:0 (index 0) and new:quest:0, with the quest giver and
//   involved list referencing new:npc:0 and the quest linked to pressure:1
// - update unknown npc:99 (rejected)
// - add fact:3
// - attempt a pressure create (opening only, rejected)
// - an invalid beat expression (dropped)
// - an unknown optional npc:99 in quest involved (dropped)
// - change the scene
const VALID_ACT1_RESPONSE = {
  beats: [
    {
      kind: "narration",
      text: "Nerissa lifts the lantern and turns toward the stair.",
      expression: 12,
    },
    {
      kind: "dialogue",
      speaker: "Nerissa Vale",
      text: "I saw the tower door open at midnight. A hooded lantern went up, and no one came down.",
    },
    {
      kind: "dialogue",
      speaker: "Sister Halden",
      text: "Then the lock chain is the next place to look.",
    },
  ],
  recap:
    "Nerissa describes the hooded lantern, and Sister Halden offers to guide the player to the lock chain.",
  choices: [
    { kind: "say", text: "Ask Sister Halden why the lock chain matters." },
    { kind: "do", text: "Walk to the lock house and inspect the chain." },
  ],
  changes: {
    npcs: [
      {
        op: "create",
        ref: "new:npc:0",
        name: "Sister Halden",
        role: "Tower Keeper",
        summary: "Watches the lantern tower door and keeps its spare key.",
        want: "Keep the tower door sealed until dawn.",
        nextAction: "Check the lock chain at the tower foot.",
      },
      {
        op: "update",
        id: "npc:1",
        changes: {
          summary: "Keeps the harbor log and saw a hooded lantern climb the tower.",
          nextAction: "Hold the lantern at the tower stair.",
        },
      },
      {
        op: "update",
        id: "npc:99",
        changes: { summary: "This target does not exist." },
      },
    ],
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Inspect the Lock Chain",
        kind: "side",
        objective: "Check the lock chain at the foot of the lantern tower.",
        stakes: "The tower door stays open to the smugglers.",
        giver: "new:npc:0",
        involved: ["new:npc:0", "npc:99"],
        pressureId: "pressure:1",
      },
      {
        op: "update",
        id: "quest:1",
        changes: {
          objective: "Reach the lantern tower stair and speak with its keeper before dusk.",
        },
      },
    ],
    facts: [
      {
        op: "add",
        text: "Sister Halden keeps the spare key to the lantern tower door.",
        kind: "possession",
        about: "npc:1",
      },
    ],
    pressures: [
      {
        op: "create",
        ref: "new:pressure:0",
        name: "The Smugglers' Lantern",
        goal: "Unload the contraband unseen.",
        nextMove: "Signal the ferry with a red lamp.",
        sign: "A red lamp flickers under the quay.",
        consequence: "The contraband reaches the market before dawn.",
      },
    ],
    scene: {
      location: "The Lantern Tower stair",
      present: ["npc:1", "new:npc:0", "player"],
    },
  },
};

// Act 2 closes an earlier fact and moves the side quest from offered to active.
const VALID_ACT2_RESPONSE = {
  beats: [
    { kind: "narration", text: "The lock chain hangs slack against the wet stone." },
    {
      kind: "dialogue",
      speaker: "Sister Halden",
      text: "The ferry rope is tied to this chain. Cut one and the tower bell rings.",
    },
  ],
  recap:
    "At the lock chain, Sister Halden explains the bell alarm, and the harbor key proves the first tower clue is settled.",
  choices: [
    { kind: "do", text: "Follow the chain back to the ferry rope." },
    { kind: "say", text: "Ask Nerissa to watch the tower window." },
  ],
  changes: {
    npcs: [],
    quests: [{ op: "update", id: "quest:2", changes: { status: "active" } }],
    facts: [{ op: "close", id: "fact:1" }],
    pressures: [],
  },
};

// Try offer for the Roll/Miss flow. The harness chooses one fixed offer from
// SCRIPTED_TRY_ROLL_OFFERS for the real check id, so the deterministic rules
// yield a Miss. The response keeps the same canned prose and changes.
const TRY_ROLL_RESPONSE = {
  beats: [
    { kind: "narration", text: "The flooded stair climbs toward the dark lantern tower." },
    {
      kind: "dialogue",
      speaker: "Nerissa Vale",
      text: "If you cross now, the tide decides whether the tower answers.",
    },
  ],
  recap: "Mara prepares to cross the flooded stair to reach the lantern tower.",
  choices: [
    { kind: "do", text: "Test the first wet step with the brass key." },
    { kind: "say", text: "Ask Nerissa to hold the lantern steady." },
  ],
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

// One die with success only at the maximum and cost one step below it makes
// the Miss band most of the range. Several fixed side counts give the harness
// a set of pre-authored offers to choose from for the deterministic dice.
const TRY_ROLL_OFFER_SIDES = [100, 97, 89, 83, 79, 73, 71, 67, 61, 59, 53, 47];
export const SCRIPTED_TRY_ROLL_OFFERS = Object.freeze(
  TRY_ROLL_OFFER_SIDES.map((sides) =>
    Object.freeze({
      count: 1,
      sides,
      successAt: sides,
      costAt: sides - 1,
      stake: "Cross the flooded stair to the lantern tower before the tide turns.",
      onCost: "Reach the tower door, but drop the brass key into the surge.",
      onMiss: "The surge knocks Mara back to the quay and the tower stair stays out of reach.",
      pressureId: "pressure:1",
    }),
  ),
);

const TRY_BACK_OFF_RESPONSE = {
  beats: [
    { kind: "narration", text: "The dark stair rises beside the lock house while the fog thickens." },
    {
      kind: "dialogue",
      speaker: "Bram Ostrin",
      text: "The keeper is still awake. One wrong step and the whole quay will hear it.",
    },
  ],
  recap: "Mara studies the dark stair beside the lock house before deciding to climb.",
  choices: [
    { kind: "say", text: "Ask Bram who holds the lock house keys." },
    { kind: "do", text: "Check the chain beside the tower stair." },
  ],
  check: {
    count: 2,
    sides: 6,
    successAt: 10,
    costAt: 7,
    stake: "Slip past the lock keeper along the dark stair.",
    onCost: "Get past the keeper, but leave the lantern behind.",
    onMiss: "The lock keeper bars the stair and calls for the warden.",
    pressureId: "pressure:2",
  },
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

const ROLL_MISS_RESPONSE = {
  beats: [
    {
      kind: "narration",
      text: "The surge catches Mara at the third step and throws her back to the quay. The brass key slips into the water.",
    },
    {
      kind: "dialogue",
      speaker: "Nerissa Vale",
      text: "The stair is lost for now. The water is already at the market steps.",
    },
  ],
  recap: "Mara loses her footing on the flooded stair as the tide climbs toward the market.",
  choices: [
    { kind: "say", text: "Ask Nerissa for another way to the tower." },
    { kind: "do", text: "Check the tide gauge before trying again." },
  ],
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

const BACK_OFF_RESPONSE = {
  beats: [
    {
      kind: "narration",
      text: "Mara steps back from the dark stair and lets the lock keeper walk past.",
    },
    {
      kind: "dialogue",
      speaker: "Bram Ostrin",
      text: "Wise to wait. The stair will still be there when the water drops.",
    },
  ],
  recap: "Mara withdraws from the dark stair and the lock keeper keeps watch.",
  choices: [
    { kind: "do", text: "Inspect the lock chain with Bram." },
    { kind: "say", text: "Ask Bram about the lamp in the tower." },
  ],
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

// World move scenarios for Checkpoint 4. The provider reads the delivered move
// id from the prompt and returns a moveAck for it. A pressure sign update on
// pressure:1 nudges the existing opening pressure for the next Turn.
const WORLD_NUDGE_SIGN = "The quay stones glisten under a red lantern.";

function worldMoveResponse(pressures) {
  return {
    beats: [
      { kind: "narration", text: "The harbor water lifts against the quay stones." },
      { kind: "dialogue", speaker: "Nerissa Vale", text: "The tide is moving faster than the gauge says." },
    ],
    recap: "The harbor water rises against the quay while the tower stays dark.",
    choices: [{ kind: "do", text: "Watch the water line on the quay stones." }],
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures,
    },
  };
}

const WORLD_NUDGE_RESPONSE = worldMoveResponse([
  { op: "update", id: "pressure:1", changes: { sign: WORLD_NUDGE_SIGN } },
  { op: "update", id: "pressure:2", changes: { status: "resolved" } },
  { op: "update", id: "pressure:3", changes: { status: "dormant" } },
]);
const WORLD_DEFER_RESPONSE = worldMoveResponse([]);
const WORLD_SHOW_RESPONSE = worldMoveResponse([]);
const WORLD_TRIGGER_RESPONSE = worldMoveResponse([
  { op: "update", id: "pressure:3", changes: { status: "active" } },
]);

// History scenarios for Checkpoint 5. historyTry returns the selected canned
// check offer and a shown acknowledgement for the delivered move. The
// regeneration returns a different check and a conflicting acknowledgement so
// the ignore notices are proven. historyFresh is the ordinary Act on a branch.
const HISTORY_FRESH_RESPONSE = {
  beats: [{ kind: "narration", text: "The ferry casts off into the fog." }],
  recap: "The ferry leaves the quay on a fresh branch.",
  choices: [{ kind: "do", text: "Watch the harbor from the water." }],
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

const HISTORY_REGENERATE_RESPONSE = {
  beats: [
    { kind: "narration", text: "The flooded stair rises again beside the dark lantern tower." },
    {
      kind: "dialogue",
      speaker: "Nerissa Vale",
      text: "The tide still decides the crossing. Try again and keep your footing.",
    },
  ],
  recap: "Mara tries the flooded stair again while the tide grips the lantern tower.",
  choices: [
    { kind: "do", text: "Test the first wet step with the brass key." },
    { kind: "say", text: "Ask Nerissa to hold the lantern steady." },
  ],
  changes: { npcs: [], quests: [], facts: [], pressures: [] },
};

export const SCRIPTED_HISTORY_REGENERATE_CHECK = Object.freeze({
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "A different check the model tries to add on regeneration.",
  onCost: "A different cost the model tries to add on regeneration.",
  onMiss: "A different miss the model tries to add on regeneration.",
});

const INVALID_RESPONSES = [
  JSON.stringify({ beats: [], recap: "", choices: [], changes: {} }),
  JSON.stringify({ error: "invalid scripted opening" }),
];

const RESPONSE_TEXT_BY_SCENARIO = {
  opening: JSON.stringify(VALID_OPENING_RESPONSE),
  act1: JSON.stringify(VALID_ACT1_RESPONSE),
  act2: JSON.stringify(VALID_ACT2_RESPONSE),
  rollMiss: JSON.stringify(ROLL_MISS_RESPONSE),
  tryBackOff: JSON.stringify(TRY_BACK_OFF_RESPONSE),
  backOff: JSON.stringify(BACK_OFF_RESPONSE),
  historyFresh: JSON.stringify(HISTORY_FRESH_RESPONSE),
};

export const SCRIPTED_RESPONSES = Object.freeze({
  act1: VALID_ACT1_RESPONSE,
  act2: VALID_ACT2_RESPONSE,
  tryRoll: TRY_ROLL_RESPONSE,
  tryBackOff: TRY_BACK_OFF_RESPONSE,
  rollMiss: ROLL_MISS_RESPONSE,
  backOff: BACK_OFF_RESPONSE,
  worldNudge: WORLD_NUDGE_RESPONSE,
  worldDefer: WORLD_DEFER_RESPONSE,
  worldShow: WORLD_SHOW_RESPONSE,
  worldTrigger: WORLD_TRIGGER_RESPONSE,
  historyFresh: HISTORY_FRESH_RESPONSE,
});

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("\n");
  }
  return "";
}

// Roll and Back off prompts have no scripted action marker. Their current
// prompt ends with the exact resolution instruction, so only a message that
// ends with that instruction selects the matching scenario.
const ROLL_RESOLUTION_INSTRUCTION =
  "Resolve the check result below as an established fact. Narrate the story beats and changes around it. Do not change the dice, total, band, stake, or consequences. Do not add a new check.";
const BACK_OFF_RESOLUTION_INSTRUCTION =
  "The player withdraws from the stake instead of resolving the check. Narrate the withdrawal, the refusal, and what it changes in the scene. Do not add a new check or invent any check resolution.";

function resolutionScenarioForMessages(messages) {
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = messageText(messages[index]?.content).trimEnd();
    if (text.endsWith(ROLL_RESOLUTION_INSTRUCTION)) return "rollMiss";
    if (text.endsWith(BACK_OFF_RESOLUTION_INSTRUCTION)) return "backOff";
  }
  return null;
}

const REGENERATION_FACTS_HEADER = "Regeneration facts (established; do not change them):";

// The prompt puts the campaign premise first and the current player action
// later. Recent turns can repeat an earlier action marker, so the last marker
// in the joined prompt selects the scenario when no resolution instruction is
// current. A historyTry marker with a regeneration facts section selects the
// conflicting regeneration scenario.
function scenarioForMessages(messages) {
  const resolutionScenario = resolutionScenarioForMessages(messages);
  if (resolutionScenario) return resolutionScenario;
  const joined = Array.isArray(messages)
    ? messages.map((message) => messageText(message?.content)).join("\n")
    : "";
  let markerScenario = "opening";
  const matches = [...joined.matchAll(/\[tavola-scripted:([a-z0-9-]+)\]/gu)];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const name = matches[index]?.[1];
    if (!name) continue;
    const scenario = SCRIPTED_MARKER_ALIASES.get(name) ?? name;
    if (SCRIPTED_SCENARIOS.has(scenario)) {
      markerScenario = scenario;
      break;
    }
  }
  if (markerScenario === "historyTry" && joined.includes(REGENERATION_FACTS_HEADER)) {
    return "historyRegenerate";
  }
  return markerScenario;
}

const ROLL_SUMMARY_PATTERN =
  /Roll: dice ([0-9]+(?:, [0-9]+)*)\. Total: ([0-9]+)\. Band: (Success with a cost|Success|Miss)\./gu;
const REVEALED_DICE_PATTERN =
  /Revealed dice: ([0-9]+(?:, [0-9]+)*)\. Total: ([0-9]+)\. Band: (Success with a cost|Success|Miss)\./gu;
const CHECK_ID_PATTERN = /Check id: (check:[1-9]\d{0,9}:[0-9a-f]{12}:0)/gu;
const MOVE_ID_PATTERN = /- Move id: (move:[1-9]\d{0,9}:pressure:[1-9]\d{0,9})/gu;
const TRIGGERED_CONSEQUENCE_PATTERN =
  /- Pressure (pressure:[1-9]\d{0,9}) triggered at story point ([1-9]\d{0,9}) \(ref ([^)]+)\)\. Stored consequence: (.+)/gu;
const COPIED_CHECK_PATTERN =
  /^- Copied check offer: ([0-9]+)d([0-9]+); Success at ([0-9]+) or more; Success with a cost at ([0-9]+) or more; Stake: (.*?); Cost: (.*?); Miss: (.*?)(?:; Linked pressure: (pressure:[1-9]\d{0,9}))?\.$/mu;
const COPIED_MOVE_PATTERN =
  /^- Copied world-move outcome: Move id: (move:[1-9]\d{0,9}:pressure:[1-9]\d{0,9}); Pressure (pressure:[1-9]\d{0,9}): (.*?); Delivery: ([12]) of 2; Outcome: (shown|changed|deferred|offscreen|missing acknowledgement|superseded); Acknowledgement: (shown|changed|deferred|none)\.$/mu;

function parseRegenerationFacts(text) {
  if (!text.includes(REGENERATION_FACTS_HEADER)) return null;
  const checkMatch = COPIED_CHECK_PATTERN.exec(text);
  const moveMatch = COPIED_MOVE_PATTERN.exec(text);
  if (!checkMatch && !moveMatch) return null;
  return {
    copiedCheck: checkMatch
      ? {
          count: Number.parseInt(checkMatch[1], 10),
          sides: Number.parseInt(checkMatch[2], 10),
          successAt: Number.parseInt(checkMatch[3], 10),
          costAt: Number.parseInt(checkMatch[4], 10),
          stake: checkMatch[5],
          onCost: checkMatch[6],
          onMiss: checkMatch[7],
          ...(checkMatch[8] ? { pressureId: checkMatch[8] } : {}),
        }
      : null,
    copiedMove: moveMatch
      ? {
          id: moveMatch[1],
          pressureId: moveMatch[2],
          text: moveMatch[3],
          delivery: Number.parseInt(moveMatch[4], 10),
          outcome: moveMatch[5] === "missing acknowledgement" ? "missing" : moveMatch[5],
          ack: moveMatch[6] === "none" ? null : moveMatch[6],
        }
      : null,
  };
}

function parseRollLines(text, pattern) {
  const found = [];
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    found.push({
      dice: match[1].split(", ").map((value) => Number.parseInt(value, 10)),
      total: Number.parseInt(match[2], 10),
      bandLabel: match[3],
    });
  }
  return found;
}

function promptSignals(messages) {
  const text = Array.isArray(messages)
    ? messages.map((message) => messageText(message?.content)).join("\n")
    : "";
  const checkIds = [];
  CHECK_ID_PATTERN.lastIndex = 0;
  let match;
  while ((match = CHECK_ID_PATTERN.exec(text)) !== null) {
    if (!checkIds.includes(match[1])) checkIds.push(match[1]);
  }
  const moveIds = [];
  MOVE_ID_PATTERN.lastIndex = 0;
  while ((match = MOVE_ID_PATTERN.exec(text)) !== null) {
    if (!moveIds.includes(match[1])) moveIds.push(match[1]);
  }
  const triggeredConsequences = [];
  TRIGGERED_CONSEQUENCE_PATTERN.lastIndex = 0;
  while ((match = TRIGGERED_CONSEQUENCE_PATTERN.exec(text)) !== null) {
    triggeredConsequences.push({
      pressureId: match[1],
      storyPoint: Number.parseInt(match[2], 10),
      ref: match[3],
      consequence: match[4].trim(),
    });
  }
  return {
    rollSummaries: parseRollLines(text, ROLL_SUMMARY_PATTERN),
    revealedDice: parseRollLines(text, REVEALED_DICE_PATTERN),
    checkIds,
    moveIds,
    triggeredConsequences,
    regenerationFacts: parseRegenerationFacts(text),
  };
}

function copySignals(signals) {
  return {
    rollSummaries: signals.rollSummaries.map((entry) => ({ ...entry, dice: [...entry.dice] })),
    revealedDice: signals.revealedDice.map((entry) => ({ ...entry, dice: [...entry.dice] })),
    checkIds: [...signals.checkIds],
    moveIds: [...signals.moveIds],
    triggeredConsequences: signals.triggeredConsequences.map((entry) => ({ ...entry })),
    regenerationFacts:
      signals.regenerationFacts === null
        ? null
        : {
            copiedCheck:
              signals.regenerationFacts.copiedCheck === null
                ? null
                : { ...signals.regenerationFacts.copiedCheck },
            copiedMove:
              signals.regenerationFacts.copiedMove === null
                ? null
                : { ...signals.regenerationFacts.copiedMove },
          },
  };
}

function readJsonBody(request, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    request.on("data", (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > maxBytes) {
        failed = true;
        reject(new Error("Request body is too large."));
        return;
      }
      chunks.push(chunk);
    });
    request.on("error", (error) => {
      if (failed) return;
      failed = true;
      reject(error);
    });
    request.on("end", () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Request body is not valid JSON."));
      }
    });
  });
}

function sendJson(response, status, body) {
  if (response.writableEnded || response.destroyed) return false;
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  response.end(payload);
  return true;
}

function completionBody(content, callId) {
  const promptTokens = 128;
  const completionTokens = Math.max(1, Math.ceil(content.length / 4));
  return {
    id: `chatcmpl-scripted-${callId}`,
    object: "chat.completion",
    created: 0,
    model: SCRIPTED_MODEL_ID,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

export async function startScriptedProvider(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const delayMs =
    Number.isFinite(options.delayMs) && options.delayMs > 0 ? Math.floor(options.delayMs) : 10_000;
  const calls = [];
  const scenarioCalls = new Map();
  const sockets = new Set();
  const pendingDelays = new Set();
  const readyCheckOffers = new Map();
  const checkOfferWaiters = new Map();
  const scenarioHolds = new Map();
  let nextCallId = 1;

  function waitForCheckOffer(scenario) {
    const ready = readyCheckOffers.get(scenario);
    if (ready) {
      readyCheckOffers.delete(scenario);
      return Promise.resolve(ready);
    }
    return new Promise((resolve) => {
      checkOfferWaiters.set(scenario, resolve);
    });
  }

  function provideCheckOffer(scenario, offer) {
    if (scenario !== "tryRoll" && scenario !== "historyTry") {
      throw new Error("Only the tryRoll and historyTry scenarios accept a selected check offer.");
    }
    if (!offer || typeof offer !== "object") {
      throw new Error("A check offer object is required.");
    }
    const waiter = checkOfferWaiters.get(scenario);
    if (waiter) {
      checkOfferWaiters.delete(scenario);
      waiter(offer);
      return;
    }
    readyCheckOffers.set(scenario, offer);
  }

  function holdNextScenarioCall(scenario) {
    let releaseGate;
    const gate = new Promise((resolve) => {
      releaseGate = resolve;
    });
    let markStarted;
    const started = new Promise((resolve) => {
      markStarted = resolve;
    });
    scenarioHolds.set(scenario, { gate, markStarted });
    return {
      started,
      release() {
        releaseGate();
      },
    };
  }

  function nextScenarioCall(scenario) {
    const value = (scenarioCalls.get(scenario) ?? 0) + 1;
    scenarioCalls.set(scenario, value);
    return value;
  }

  function finishCall(call, outcome) {
    if (call.outcome !== "pending") return;
    call.outcome = outcome;
    call.aborted = outcome === "aborted";
    call.finishedAt = new Date().toISOString();
    call.durationMs = Math.max(0, Date.now() - call.startedMs);
  }

  function waitForDelay(response, call) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingDelays.delete(entry);
        response.off("close", onClose);
        if (outcome === "aborted") finishCall(call, "aborted");
        resolve(outcome);
      };
      const timer = setTimeout(() => settle("completed"), delayMs);
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = { cancel: () => settle("aborted") };
      pendingDelays.add(entry);
      response.on("close", onClose);
    });
  }

  function waitForHold(response, call, gate) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingDelays.delete(entry);
        response.off("close", onClose);
        if (outcome === "aborted") finishCall(call, "aborted");
        resolve(outcome);
      };
      const timer = setTimeout(() => settle("completed"), 30_000);
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = { cancel: () => settle("aborted") };
      pendingDelays.add(entry);
      response.on("close", onClose);
      gate.then(() => settle("completed"));
    });
  }

  async function handleChatCompletions(request, response) {
    const body = await readJsonBody(request);
    const scenario = scenarioForMessages(body?.messages);
    const callNumber = nextScenarioCall(scenario);
    const call = {
      id: nextCallId,
      scenario,
      outcome: "pending",
      aborted: false,
      startedAt: new Date().toISOString(),
      startedMs: Date.now(),
      finishedAt: null,
      durationMs: null,
      requestIndex: callNumber,
      signals: promptSignals(body?.messages),
    };
    nextCallId += 1;
    calls.push(call);

    const hold = scenarioHolds.get(scenario);
    if (hold) {
      scenarioHolds.delete(scenario);
      hold.markStarted();
      const outcome = await waitForHold(response, call, hold.gate);
      if (outcome === "aborted") return;
    }

    if (scenario === "invalid") {
      const content = INVALID_RESPONSES[Math.min(callNumber - 1, INVALID_RESPONSES.length - 1)];
      const sent = sendJson(response, 200, completionBody(content, call.id));
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }

    if (scenario === "delay") {
      const outcome = await waitForDelay(response, call);
      if (outcome === "aborted") return;
      const sent = sendJson(response, 200, completionBody(RESPONSE_TEXT_BY_SCENARIO.opening, call.id));
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }

    if (scenario === "tryRoll" || scenario === "historyTry") {
      const offer = await waitForCheckOffer(scenario);
      const reply = { ...TRY_ROLL_RESPONSE, check: offer };
      if (scenario === "historyTry") {
        const moveId = call.signals.moveIds.at(-1) ?? null;
        if (!moveId) throw new Error("historyTry needs a delivered move id in the prompt.");
        reply.moveAck = { moveId, outcome: "shown" };
      }
      const content = JSON.stringify(reply);
      const sent = sendJson(response, 200, completionBody(content, call.id));
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }

    if (scenario === "historyRegenerate") {
      const copiedMoveId = call.signals.regenerationFacts?.copiedMove?.id ?? null;
      if (!copiedMoveId) throw new Error("historyRegenerate needs a copied move id in the prompt.");
      const reply = {
        ...HISTORY_REGENERATE_RESPONSE,
        check: SCRIPTED_HISTORY_REGENERATE_CHECK,
        moveAck: { moveId: copiedMoveId, outcome: "deferred" },
      };
      const content = JSON.stringify(reply);
      const sent = sendJson(response, 200, completionBody(content, call.id));
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }

    if (
      scenario === "worldNudge" ||
      scenario === "worldDefer" ||
      scenario === "worldShow" ||
      scenario === "worldTrigger"
    ) {
      const base = SCRIPTED_RESPONSES[scenario];
      const moveId = call.signals.moveIds.at(-1) ?? null;
      const pressures = base.changes.pressures.map((entry) => ({
        ...entry,
        changes: { ...entry.changes },
      }));
      const reply = { ...base, changes: { ...base.changes, pressures } };
      if (moveId && scenario !== "worldNudge") {
        reply.moveAck = { moveId, outcome: scenario === "worldDefer" ? "deferred" : "shown" };
      }
      const content = JSON.stringify(reply);
      const sent = sendJson(response, 200, completionBody(content, call.id));
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }

    const content = RESPONSE_TEXT_BY_SCENARIO[scenario] ?? RESPONSE_TEXT_BY_SCENARIO.opening;
    const sent = sendJson(response, 200, completionBody(content, call.id));
    finishCall(call, sent ? "completed" : "aborted");
  }

  async function handleRequest(request, response) {
    const pathname = new URL(request.url ?? "/", `http://${host}`).pathname.replace(/\/+$/u, "") || "/";
    if (request.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
      sendJson(response, 200, {
        object: "list",
        data: [{ id: SCRIPTED_MODEL_ID, object: "model", created: 0, owned_by: "tavola-proof" }],
      });
      return;
    }
    if (
      request.method === "POST" &&
      (pathname === "/v1/chat/completions" || pathname === "/chat/completions")
    ) {
      await handleChatCompletions(request, response);
      return;
    }
    sendJson(response, 404, { error: { message: "Not found.", type: "invalid_request_error" } });
  }

  const server = createServer((request, response) => {
    handleRequest(request, response).catch(() => {
      sendJson(response, 500, { error: { message: "Scripted provider failed.", type: "server_error" } });
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : requestedPort;

  return {
    host,
    port,
    baseUrl: `http://${host}:${port}`,
    model: SCRIPTED_MODEL_ID,
    delayMs,
    provideCheckOffer,
    holdNextScenarioCall,
    getCalls() {
      return calls.map((call) => ({
        id: call.id,
        scenario: call.scenario,
        outcome: call.outcome,
        aborted: call.aborted,
        startedAt: call.startedAt,
        finishedAt: call.finishedAt,
        durationMs: call.durationMs,
        requestIndex: call.requestIndex,
        signals: copySignals(call.signals),
      }));
    },
    totalCalls() {
      return calls.length;
    },
    callsForScenario(scenario) {
      return this.getCalls().filter((call) => call.scenario === scenario);
    },
    summary() {
      const byScenario = {};
      for (const call of calls) {
        const entry = (byScenario[call.scenario] ??= { calls: 0, completed: 0, aborted: 0, pending: 0 });
        entry.calls += 1;
        if (call.outcome === "completed") entry.completed += 1;
        else if (call.outcome === "aborted") entry.aborted += 1;
        else entry.pending += 1;
      }
      return {
        totalCalls: calls.length,
        byScenario,
        delayMs,
      };
    },
    async close() {
      for (const entry of [...pendingDelays]) entry.cancel();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      return true;
    },
  };
}
