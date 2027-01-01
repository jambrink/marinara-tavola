// Deterministic OpenAI-compatible provider for the stock-Engine platform proof.
// It serves POST /v1/chat/completions and GET /v1/models on loopback and picks
// a canned reply from the call type and the last scripted marker in the prompt.
// It uses Node http only. Its call log keeps small structured signals and never
// stores prompt text or credentials.

import { createServer } from "node:http";

export const SCRIPTED_MODEL_ID = "tavola-scripted";

export const SCRIPTED_MARKERS = Object.freeze({
  opening: "[tavola-scripted:opening]",
  delay: "[tavola-scripted:delay]",
  setup: "[tavola-scripted:setup]",
  guidedPropose: "[tavola-scripted:guided-propose]",
  guidedRefine: "[tavola-scripted:guided-refine]",
  pitchAlt: "[tavola-scripted:pitch-alt]",
  act1: "[tavola-scripted:act1]",
  act2: "[tavola-scripted:act2]",
  checkRoll: "[tavola-scripted:check-roll]",
  checkBackOff: "[tavola-scripted:check-back-off]",
  checkForced: "[tavola-scripted:check-forced]",
  checkInstant: "[tavola-scripted:check-instant]",
  historyCheck: "[tavola-scripted:history-check]",
  historyFresh: "[tavola-scripted:history-fresh]",
  recordsFail: "[tavola-scripted:records-fail]",
  dueKnows: "[tavola-scripted:due-knows]",
  storyIdle: "[tavola-scripted:story-idle]",
  storyClose: "[tavola-scripted:story-close]",
  storyNew: "[tavola-scripted:story-new]",
  speakerAct: "[tavola-scripted:speaker-act]",
  speakerUnsupported: "[tavola-scripted:speaker-unsupported]",
});

export const SCRIPTED_DUE_KNOWS_SAY_TEXT = `Note the promise and ask what the tower keeper saw. ${SCRIPTED_MARKERS.dueKnows}`;

const MARKER_SCENARIOS = new Map([
  ["opening", "opening"],
  ["delay", "opening"],
  ["setup", "setup"],
  ["guided-propose", "guidedPropose"],
  ["guided-refine", "guidedRefine"],
  ["pitch-alt", "pitchAlt"],
  ["act1", "act1"],
  ["act2", "act2"],
  ["check-roll", "checkRoll"],
  ["check-back-off", "checkBackOff"],
  ["check-forced", "checkForced"],
  ["check-instant", "checkInstant"],
  ["history-check", "historyCheck"],
  ["history-fresh", "historyFresh"],
  ["records-fail", "recordsFail"],
  ["due-knows", "dueKnows"],
  ["story-idle", "storyIdle"],
  ["story-close", "storyClose"],
  ["story-new", "storyNew"],
  ["speaker-act", "speakerAct"],
  ["speaker-unsupported", "speakerUnsupported"],
]);

export const SCRIPTED_PLAN = Object.freeze({
  hook: "HIDDEN_PLAN_HOOK The warden's brother doused the lantern to hide a landing under the quay.",
  opening: "The fogbound harbor waits as the tide gauge climbs and the lantern tower stands dark.",
  threads: [
    {
      title: "Light the lantern tower",
      objective: "Reach the dark tower and learn why its light failed.",
      lead: "The harbor warden at the quay",
      contact: "Nerissa Vale",
      secret: "HIDDEN_PLAN_SECRET Nerissa knows who climbed the tower and keeps the spare key.",
      turn: "HIDDEN_PLAN_TURN The spare key opens the tower stair from the quay.",
      conclusion: "HIDDEN_PLAN_CONCLUSION The warden offers the key if you relight the lantern before dawn.",
    },
    {
      title: "Steady the lock gate",
      objective: "Keep the lower streets above the evening surge.",
      lead: "A rusted gate chain at the lock house",
      contact: "Bram Ostrin",
      secret: "HIDDEN_PLAN_SECRET_TWO The lock keeper loosened the chain on purpose.",
      turn: "HIDDEN_PLAN_TURN_TWO The loose chain leads to a hidden sluice under the lock house.",
      conclusion:
        "HIDDEN_PLAN_CONCLUSION_TWO The lock keeper offers to seal the sluice if you keep the gate open.",
    },
  ],
  pressures: [
    {
      name: "The Rising Tide",
      goal: "Flood the lower harbor streets before dusk.",
      sign: "Water spills over the quay stones.",
      consequence: "The lower streets close and the harbor is cut off.",
      moves: [
        "Water reaches the market steps.",
        "The quay lanterns sink below the surge.",
        "The lock house floor floods.",
        "The lower streets close and the harbor is cut off.",
      ],
    },
  ],
  traits: {
    strengths: ["charm", "stealth", "trickery"],
    weakness: "brawling",
  },
  storyChapters: 2,
});

export const SCRIPTED_STORY_PLAN = Object.freeze({
  hook: "The bell under the quay rings only when the tide turns. Someone waits at the old landing for an answer.",
  opening: "Across the harbor the bell rings once, and a lantern moves along the east quay.",
  storyChapters: 2,
  threads: [
    {
      title: "Answer the harbor bell",
      objective: "Find who rings the bell under the quay before dawn.",
      lead: "The east quay landing",
      contact: "Nerissa Vale",
      secret: "HIDDEN_NEW_STORY_SECRET The bell rope runs to the old landing under the east quay.",
      turn: "HIDDEN_NEW_STORY_TURN The landing holds a hidden bell rope and fresh footprints.",
      conclusion:
        "HIDDEN_NEW_STORY_CONCLUSION The bell keeper offers the passage under the quay if the rope stays still.",
    },
  ],
  pressures: [
    {
      name: "The East Quay Watch",
      goal: "Clear the east quay before the next bell.",
      sign: "Lanterns gather along the east quay.",
      consequence: "The east quay closes and the landing is sealed.",
      moves: [
        "Lanterns gather on the east quay.",
        "The landing gate swings shut.",
        "Boats are turned from the east quay.",
        "The east quay closes and the landing is sealed.",
      ],
    },
  ],
});

export const SCRIPTED_CHAPTER_PLAN = Object.freeze({
  hook: "The warden's brother doused the lantern to hide a landing under the quay. The next chapter follows the landing.",
  threads: [
    {
      title: "Hold the harbor through the night",
      objective: "Keep the lower streets and the tower stair safe until dawn.",
      lead: "The lock house at the harbor mouth",
      contact: "Bram Ostrin",
      secret: "HIDDEN_CHAPTER_SECRET Bram loosened the gate chain to slow the surge.",
      turn: "HIDDEN_CHAPTER_TURN Bram shows the hidden sluice under the lock house.",
      conclusion:
        "HIDDEN_CHAPTER_CONCLUSION Bram offers to seal the sluice if the player guards the chain until dawn.",
    },
  ],
  pressures: [
    {
      name: "The Harbor Watch",
      goal: "Close the quay before the next tide.",
      sign: "Watch lanterns gather at the harbor mouth.",
      consequence: "The quay closes and the harbor is sealed.",
      moves: [
        "Watch lanterns line the quay.",
        "The harbor gate closes.",
        "Boats are held at the mole.",
        "The quay closes and the harbor is sealed.",
      ],
    },
  ],
});

export const SCRIPTED_STORY_CLOSE_HOW = "The tower light stays lit until dawn.";

export const SCRIPTED_PITCH = Object.freeze({
  primary: Object.freeze({
    start: "A fogbound harbor wakes beneath a dark lantern tower.",
    hook: "The tower light failed at midnight, and nobody has come back down the stair.",
    play: "A tense harbor mystery of clues, tides, and watchful neighbors.",
    directions: [
      "Follow the warden's lantern to the tower stair.",
      "Trace the red lamp under the quay to the lock house.",
      "Keep the lower streets dry while the tide climbs.",
      "A fourth direction that the pitch parser drops.",
    ],
    warnings: ["Dropped 1 extra direction."],
  }),
  alt: Object.freeze({
    start: "Three lanterns go dark along the harbor wall at dusk.",
    hook: "A red lamp under the quay signals a hidden landing.",
    play: "A watchful harbor mystery with a rising tide and a narrow window.",
    directions: [
      "Question the lock keeper about the gate chain.",
      "Guard the lower streets from the evening surge.",
    ],
  }),
});

export const SCRIPTED_GUIDED = Object.freeze({
  propose: Object.freeze({
    fields: {
      title: "The Lantern Tide",
      premise: "A fogbound harbor wakes beneath a dark lantern tower while the tide climbs the quay.",
      tone: "tense and hopeful",
      writingDirections: "Keep the pace quick and use the harbor details.",
    },
    characters: [
      {
        name: "Mara",
        description: "A ferry pilot with a brass harbor key and a steady hand.",
        hook: "Owes the harbor warden a debt.",
        drive: "Protect the lower streets.",
      },
      {
        name: "Tobin",
        description: "A lock clerk who knows every gate chain.",
        hook: "Fears the water will close the harbor.",
        drive: "Keep the lock records honest.",
      },
      {
        name: "Sela",
        description: "A tower watcher with a bright lantern.",
        hook: "Saw a hooded figure climb the stair.",
        drive: "Find out who darkened the tower.",
      },
      {
        name: "Oren",
        description: "A ferry hand who works the night tide.",
        hook: "Heard a bell buoy ring with no boat in sight.",
        drive: "Keep the ferry clear of the surge.",
      },
    ],
    yourHook: "Keep the ferry afloat until dawn.",
    questions: [
      {
        text: "What matters most when the tide turns?",
        options: ["Protect neighbors.", "Find the truth.", "Keep a promise."],
      },
      {
        text: "What do you hide from the harbor?",
        options: ["A debt.", "A fear.", "A favor."],
      },
      {
        text: "How do you face a locked gate?",
        options: ["Ask the keeper.", "Find another way.", "Pick the lock."],
      },
    ],
  }),
  refine: Object.freeze({
    fields: {
      title: "The Lantern Tide",
      premise: "A fogbound harbor wakes beneath a dark lantern tower while the tide climbs the quay.",
      tone: "tense and urgent",
      writingDirections: "Keep the pace quick and use the harbor details.",
    },
    characters: [
      {
        name: "Mara",
        description: "A ferry pilot with a brass harbor key and a steady hand.",
        hook: "Owes the harbor warden a debt.",
        drive: "Protect the lower streets and answer the warden's call.",
      },
      {
        name: "Tobin",
        description: "A lock clerk who knows every gate chain.",
        hook: "Fears the water will close the harbor.",
        drive: "Keep the lock records honest.",
      },
      {
        name: "Sela",
        description: "A tower watcher with a bright lantern.",
        hook: "Saw a hooded figure climb the stair.",
        drive: "Find out who darkened the tower.",
      },
    ],
    questions: [
      {
        text: "What matters most when the tide turns?",
        options: ["Protect neighbors.", "Find the truth.", "Keep a promise."],
      },
      {
        text: "What do you hide from the harbor?",
        options: ["A debt.", "A fear.", "A favor."],
      },
    ],
  }),
});

export const SCRIPTED_DECISIONS = Object.freeze({
  checkRoll: Object.freeze({
    tier: "risky",
    backOff: "allowed",
    stake: "Cross the flooded stair to the lantern tower before the tide turns.",
    onMiss: "The surge knocks Mara back to the quay and the tower stair stays out of reach.",
    pressureId: "pressure:1",
  }),
  checkBackOff: Object.freeze({
    tier: "desperate",
    backOff: "allowed",
    stake: "Slip past the lock keeper along the dark stair.",
    onMiss: "The lock keeper bars the stair and calls for the warden.",
    onBackOff: "The lock keeper keeps your lantern until dawn.",
    pressureId: "pressure:1",
  }),
  checkForced: Object.freeze({
    tier: "hard",
    backOff: "none",
    stake: "Hold the tower door against the rising surge.",
    onMiss: "The surge forces you back from the tower door.",
    pressureId: "pressure:1",
  }),
  checkInstant: Object.freeze({
    tier: "easy",
    backOff: "allowed",
    stake: "Cross the flooded stair before the surge climbs higher.",
    onMiss: "The surge knocks Mara back to the quay and the stair stays out of reach.",
  }),
  historyCheck: Object.freeze({
    tier: "hard",
    stake: "Search the tower stair for the spare key before the water climbs.",
    onMiss: "The loose stone slips and the key drops out of reach.",
    pressureId: "pressure:1",
  }),
});

export const SCRIPTED_PROSE = Object.freeze({
  opening:
    'Fog rolls over the harbor while the tide gauge climbs past the morning mark.\n\nThe lantern tower stands *dark* above the quay. Nerissa Vale, the harbor warden, watches its window with a lantern in her hand. "The lantern tower went dark an hour ago," she says. "Nobody has come back down the stair."\n\nBeyond the breakwater a bell buoy rings once, then falls silent. Bram Ostrin leans on the lock house rail and points at the rising water. "If the lock gate stays open, the lower streets will be under water by dusk."',
  act1: 'Nerissa lifts the lantern and turns toward the tower stair.\n\n"I saw the tower door open at midnight," she says. "A hooded lantern went up, and no one came down. Sister Halden keeps the spare key at the tower foot."\n\nAt the edge of the lamplight, the hooded stranger stays where they are and watches the stair in silence.',
  act2: 'The lock chain hangs slack against the wet stone of the tower foot.\n\nSister Halden kneels beside it and taps one rusted link. "The ferry rope is tied to this chain," she says. "Cut one and the tower bell rings."\n\nA red lamp flickers once under the quay, then disappears.',
  checkRoll:
    "The flooded stair climbs toward the dark lantern tower, each wet step shining under the lantern light. The surge pulls at the lower stones as you choose your footing.\n\nHalfway up, the water rises past your knees and the next step shifts under the current.",
  checkBackOff:
    "The dark stair rises beside the lock house while the fog thickens around the lantern light. Bram Ostrin stands at the foot of the steps, his back half turned as he checks the lock chain.\n\nThe first stair board creaks under your boot, and he begins to turn.",
  rollSuccess:
    "The flooded stair holds under your boot and the tower door opens at the top. The brass key turns in the lock, and the dark lantern room waits beyond.\n\nBehind you the tide keeps climbing, but the stair stays open.",
  rollMiss:
    "The flooded stair gives way under the surge. The brass key slips from your hand and drops into the dark water as the current pushes you back toward the quay.\n\nBack on the stones, the stair rises out of reach while the tide keeps climbing.",
  checkForced:
    "The tower door shudders as the surge slams against the lower quay. Water spills through the gap and climbs the threshold.\n\nThe bolt holds for now, while the next wave gathers beyond the breakwater.",
  backOff:
    'Mara steps back from the dark stair and lets the lock keeper walk past.\n\n"Wise to wait," Bram says without turning. "The stair will still be there when the water drops."',
  historyCheck:
    "At the foot of the tower stair, a loose stone sits beside the door with a faint scratch around its edge.\n\nThe stone shifts under your fingers, and something metal catches the lantern light inside the gap.",
  historyRegenerate:
    "The tower stair is cold under your hand. A loose stone at its foot shifts, and a small iron key shows in the gap.\n\nBefore you can pull it free, a floorboard creaks somewhere above the dark landing.",
  historyFresh:
    "The ferry casts off into the fog and the quay lanterns shrink behind you.\n\nThe water carries the boat out past the breakwater while the dark tower stands silent on the shore.",
  recordsFail:
    "The tide gauge needle sticks at the high mark.\n\nThe lower steps vanish under the gray water while the lantern tower waits above.",
  dueKnows:
    'The warden writes the promise in the harbor ledger while Sister Halden takes her place at the tower foot.\n\nYou turn to the warden. "Note: the promise, and ask what the tower keeper saw!" you tell her, and a lantern moves along the quay as the fog thins.',
  storyIdle:
    "The lantern burns steady over the harbor while the tide works against the quay.\n\nAlong the breakwater, the watch keeps its post.",
  storyClose:
    "The harbor settles into the choice made at the tower door.\n\nA bell rings once over the water.",
  storyNew:
    "The bell rings again across the harbor, and a lantern moves along the east quay.\n\nMara turns toward the sound.",
  speakerAct:
    'The ferryman waves you toward the boat. "Last crossing," he calls. You step aboard and answer "Always."',
  speakerUnsupported: 'The harbor sign reads "No entry\u201D and the door stays shut while the tide climbs.',
});

const OPENING_RECORDS = {
  recap:
    "At the fogbound harbor, the warden and the lock keeper ask the player to reach the dark lantern tower before the tide floods the lower streets.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tide harbor at low moon",
    present: ["new:npc:0", "new:npc:1", "new:npc:2", "new:npc:3", "player"],
  },
  npcs: [
    {
      op: "create",
      ref: "new:npc:0",
      name: "Nerissa Vale",
      knownToPlayer: true,
      role: "Harbor Warden",
      summary: "Keeps the harbor log and watches the lantern tower.",
      want: "Find out why the tower light failed.",
      nextAction: "Check the harbor bell for a response.",
    },
    {
      op: "create",
      ref: "new:npc:1",
      name: "Bram Ostrin",
      knownToPlayer: true,
      role: "Lock Keeper",
      summary: "Operates the sea lock gates and knows the tide tables.",
      want: "Close the lock before the evening surge.",
      nextAction: "Walk to the lock house and inspect the gate chain.",
    },
    {
      op: "create",
      ref: "new:npc:2",
      name: "Tessa Quill",
      knownToPlayer: true,
      role: "Ferry Pilot",
      summary: "Owns the last dry ferry on the harbor wall.",
      want: "Keep the ferry clear of the rising water.",
      nextAction: "Tie the ferry to the stone bollard.",
    },
    {
      op: "create",
      ref: "new:npc:3",
      name: "Hooded stranger",
      knownToPlayer: false,
      role: "Unknown watcher",
      summary: "A hooded figure watching the tower stair.",
      want: "Watch the dark tower door.",
      nextAction: "Keep to the shadows by the quay.",
    },
  ],
  pressures: [],
  quests: [
    {
      op: "create",
      ref: "new:quest:0",
      title: "Light the Lantern Tower",
      kind: "main",
      status: "active",
      objective: "Reach the lantern tower and restore its signal before dusk.",
      stakes: "The lower harbor streets flood and ships strike the breakwater.",
      giver: "new:npc:0",
      involved: ["new:npc:0", "new:npc:1"],
      pressureId: "pressure:1",
      threadId: "thread:1",
    },
  ],
  facts: [
    {
      op: "add",
      text: "Nerissa saw a dim hooded lantern in the dark tower window.",
      kind: "clue",
      about: "new:npc:0",
    },
    {
      op: "add",
      text: "The player carries a brass harbor key from the ferry pilot.",
      kind: "possession",
      about: "player",
    },
  ],
  suggestions: [
    { kind: "say", text: "Nerissa, what did you see at the tower?" },
    { kind: "do", text: "Check the harbor tide gauge and the mooring ropes." },
  ],
};

const ACT1_RECORDS = {
  recap: "Nerissa describes the hooded lantern, and Sister Halden keeps the spare key at the tower foot.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "new:npc:0", "player"],
  },
  npcs: [
    {
      op: "create",
      ref: "new:npc:0",
      name: "Sister Halden",
      knownToPlayer: true,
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
      threadId: "thread:1",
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
    {
      op: "add",
      text: "A red lamp flickers under the quay.",
      kind: "scene",
    },
  ],
  pressures: [],
  suggestions: [
    { kind: "say", text: "Sister Halden, why does the lock chain matter?" },
    { kind: "do", text: "Walk to the lock house and inspect the chain." },
  ],
};

const ACT2_RECORDS = {
  recap:
    "At the lock chain, Sister Halden explains the bell alarm, and the harbor key proves the first tower clue is settled.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "npc:5", "player"],
    newScene: true,
    time: { part: "evening" },
  },
  npcs: [],
  quests: [{ op: "update", id: "quest:2", changes: { status: "active" } }],
  facts: [{ op: "close", id: "fact:1" }],
  pressures: [],
  suggestions: [
    { kind: "do", text: "Follow the chain back to the ferry rope." },
    { kind: "say", text: "Nerissa, watch the tower window for me." },
  ],
};

const CHECK_ROLL_RECORDS = {
  recap: "Mara prepares to cross the flooded stair to reach the lantern tower.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "npc:5", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [
    { kind: "do", text: "Test the first wet step with the brass key." },
    { kind: "say", text: "Nerissa, hold the lantern steady." },
  ],
};

const CHECK_BACK_OFF_RECORDS = {
  recap: "Mara studies the dark stair beside the lock house before deciding to climb.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:2", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [
    { kind: "say", text: "Bram, who holds the lock house keys?" },
    { kind: "do", text: "Check the chain beside the tower stair." },
  ],
};

const CHECK_FORCED_RECORDS = {
  recap: "Mara braces the tower door while the surge climbs the threshold.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "npc:5", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [{ kind: "do", text: "Brace the door against the next wave." }],
};

const ROLL_RECORDS = {
  recap: "The crossing ends and the tide keeps rising toward the market.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "npc:5", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [
    { kind: "say", text: "Nerissa, is there another way to the tower?" },
    { kind: "do", text: "Check the tide gauge before trying again." },
  ],
};

const BACK_OFF_RECORDS = {
  recap: "Mara withdraws from the dark stair and the lock keeper keeps watch.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:2", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [
    { kind: "say", text: "Bram, what was that lamp in the tower?" },
    { kind: "do", text: "Inspect the lock chain with Bram." },
  ],
};

const HISTORY_CHECK_RECORDS = {
  recap: "Mara searches the foot of the tower stair for the spare key.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
};

const HISTORY_REGENERATE_RECORDS = {
  recap: "Mara finds an iron key hidden under the loose stone at the tower stair.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tower stair",
    present: ["npc:1", "player"],
  },
  npcs: [],
  quests: [],
  facts: [
    {
      op: "add",
      text: "Mara found an iron key under the loose stone at the tower stair.",
      kind: "possession",
      about: "player",
    },
  ],
  pressures: [],
  suggestions: [{ kind: "do", text: "Take the iron key from the gap." }],
};

const HISTORY_FRESH_RECORDS = {
  recap: "The ferry leaves the quay on a fresh branch.",
  usedComplication: false,
  scene: { location: "The harbor wall", present: ["player"] },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [{ kind: "do", text: "Watch the harbor from the water." }],
};

const DUE_KNOWS_RECORDS = {
  recap: "Sister Halden joins the watch, and the warden sets a deadline for the lantern.",
  usedComplication: false,
  scene: {
    location: "The Lantern Ledger harbor at low moon",
    present: ["npc:1", "new:npc:0", "player"],
  },
  npcs: [
    {
      op: "update",
      id: "npc:1",
      changes: { learned: "Saw a hooded lantern climb the tower." },
    },
    {
      op: "create",
      ref: "new:npc:0",
      name: "Sister Halden",
      knownToPlayer: true,
      role: "Tower Keeper",
      summary: "Watches the lantern tower door.",
      want: "Keep the tower door sealed until dawn.",
      nextAction: "Check the lock chain at the tower foot.",
      learned: "Keeps the spare key at the tower foot.",
    },
  ],
  quests: [],
  facts: [
    {
      op: "add",
      text: "Mara promised the warden a lantern before dawn.",
      kind: "promise",
      about: "npc:1",
      due: { days: 1, part: "morning" },
    },
  ],
  pressures: [],
  suggestions: [
    { kind: "say", text: "Nerissa, what else did the window show?" },
    { kind: "do", text: "Walk the quay toward the tower foot." },
  ],
};

const STORY_IDLE_RECORDS = {
  recap: "The harbor holds its breath while the lantern stays lit.",
  usedComplication: false,
  scene: { location: "The Lantern Tide harbor", present: ["npc:1", "player"] },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
};

// Speaker proof acts keep the opening NPCs present so the candidate list
// holds known and hidden NPCs alike.
const SPEAKER_ACT_RECORDS = {
  recap: "The ferryman waves you toward the last crossing of the evening.",
  usedComplication: false,
  scene: {
    location: "The Lantern Tide harbor",
    present: ["npc:1", "npc:2", "npc:4", "player"],
  },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
};

const STORY_CLOSE_RECORDS = {
  recap: "The player decides how the tower light ends.",
  usedComplication: false,
  scene: { location: "The Lantern Tide harbor", present: ["npc:1", "player"] },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
  finaleHow: SCRIPTED_STORY_CLOSE_HOW,
};

const STORY_NEW_RECORDS = {
  recap: "The bell under the quay calls the player toward the east quay.",
  usedComplication: false,
  scene: { location: "The east quay", present: ["npc:1", "player"] },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
};

export const SCRIPTED_RECORDS = Object.freeze({
  opening: OPENING_RECORDS,
  act1: ACT1_RECORDS,
  act2: ACT2_RECORDS,
  checkRoll: CHECK_ROLL_RECORDS,
  checkBackOff: CHECK_BACK_OFF_RECORDS,
  checkForced: CHECK_FORCED_RECORDS,
  roll: ROLL_RECORDS,
  backOff: BACK_OFF_RECORDS,
  historyCheck: HISTORY_CHECK_RECORDS,
  historyRegenerate: HISTORY_REGENERATE_RECORDS,
  historyFresh: HISTORY_FRESH_RECORDS,
  dueKnows: DUE_KNOWS_RECORDS,
  storyIdle: STORY_IDLE_RECORDS,
  storyClose: STORY_CLOSE_RECORDS,
  storyNew: STORY_NEW_RECORDS,
  speakerAct: SPEAKER_ACT_RECORDS,
  speakerUnsupported: SPEAKER_ACT_RECORDS,
});

const INVALID_RECORDS_TEXT = JSON.stringify({ recap: "Incomplete records response." });

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("\n");
  }
  return "";
}

function joinedPrompt(messages) {
  if (!Array.isArray(messages)) return "";
  return messages.map((message) => messageText(message?.content)).join("\n");
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messageText(messages[index].content);
  }
  return "";
}

function systemText(messages) {
  if (!Array.isArray(messages)) return "";
  const system = messages.find((message) => message?.role === "system");
  return system ? messageText(system.content) : "";
}

function classifyCall(messages) {
  const system = systemText(messages);
  // The speaker opening is unique. It is classified first so story prose in
  // the speaker user message never reaches prose or scenario detection.
  if (system.includes("You attribute quoted dialogue to speakers.")) return "speaker";
  if (system.includes("You decide one thing only")) return "decision";
  if (system.includes("You read one finished turn")) return "records";
  if (system.includes("You are the narrator and game master")) return "narrator";
  if (system.includes("You create a hidden story plan")) return "plan";
  if (system.includes("You revise the hidden live thread set")) return "replan";
  if (system.includes("You begin the next chapter")) return "replan";
  if (system.includes("You write player-safe Story pitch candidates")) return "pitch";
  if (system.includes("You help the player prepare")) return "guided";
  return "unknown";
}

function markerForMessages(messages) {
  const joined = joinedPrompt(messages);
  const matches = [...joined.matchAll(/\[tavola-scripted:([a-z0-9-]+)\]/gu)];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const name = matches[index]?.[1];
    if (name) return name;
  }
  return null;
}

const RESOLUTION_BAND = new Map([
  ["Critical success", "critical_success"],
  ["Success", "success"],
  ["Miss", "miss"],
  ["Critical miss", "critical_miss"],
]);

function detectResolution(messages) {
  const final = lastUserText(messages);
  if (final.includes("The player pulls back.") || final.includes("The player backed off from the check.")) {
    return { kind: "back_off", band: null };
  }
  const roll = final.includes("RESULT (established):") || final.includes("Resolved check:");
  if (!roll) return null;
  const bandMatch =
    /(?:RESULT \(established\)|Resolved check): (Critical success|Critical miss|Success|Miss)(?::|\.|\n|$)/u.exec(
      final,
    );
  return { kind: "roll", band: bandMatch ? (RESOLUTION_BAND.get(bandMatch[1]) ?? null) : null };
}

function isOpeningNarratorPrompt(messages) {
  return /^# Your job\n\nOPENING$/mu.test(lastUserText(messages));
}

function scenarioFor({ callKind, marker, resolution, messages }) {
  // Speaker calls always take the speaker scenario. Their user message holds
  // story prose, so no marker, resolution, or prose signal may reroute them.
  if (callKind === "speaker") return "speaker";
  if (resolution) return resolution.kind === "roll" ? "rollResolution" : "backOffResolution";
  if (callKind === "plan") {
    return systemText(messages).includes("\nNEW STORY\n") ? "storyPlan" : "opening";
  }
  if (callKind === "replan") {
    return systemText(messages).includes("You begin the next chapter") ? "chapterReplan" : "replan";
  }
  if (marker && MARKER_SCENARIOS.has(marker)) return MARKER_SCENARIOS.get(marker);
  if (callKind === "narrator" && isOpeningNarratorPrompt(messages)) {
    return "opening";
  }
  if (callKind === "records" && joinedPrompt(messages).includes("Turn type: opening")) return "opening";
  if (callKind === "pitch") return "pitchDefault";
  if (callKind === "guided") {
    return joinedPrompt(messages).includes("Revise the setup proposal") ? "guidedRefine" : "guidedPropose";
  }
  return "unknown";
}

function promptSignals(messages, resolution) {
  const final = lastUserText(messages);
  return {
    marker: markerForMessages(messages),
    resolutionKind: resolution?.kind ?? null,
    resolutionBand: resolution?.band ?? null,
    pendingCheck: final.includes("A roll is pending; the attempt has not happened yet."),
    repair: joinedPrompt(messages).includes("Your previous reply did not match the required JSON shape."),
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

function decisionContent(name) {
  if (!name) return JSON.stringify({ check: null });
  return JSON.stringify({ check: SCRIPTED_DECISIONS[name] });
}

function openingContent(callKind) {
  if (callKind === "narrator") return SCRIPTED_PROSE.opening;
  if (callKind === "records") return JSON.stringify(OPENING_RECORDS);
  return null;
}

function pitchOutputFor(scenario) {
  const source = scenario === "pitchAlt" ? SCRIPTED_PITCH.alt : SCRIPTED_PITCH.primary;
  // Identical-render candidates keep the local slate selection deterministic for flow assertions.
  const { start, hook, play, directions } = source;
  const candidate = { start, hook, play, directions: [...directions] };
  return { pitches: [candidate, candidate, candidate, candidate] };
}

function promptSection(prompt, header) {
  const index = prompt.indexOf(header);
  if (index === -1) return "";
  const rest = prompt.slice(index + header.length).replace(/^\s*\n?/u, "");
  const end = rest.indexOf("\n\n");
  return end === -1 ? rest : rest.slice(0, end);
}

// Updates the ids and text of existing live threads so a cold Replan is a
// no-op and never changes titles. Keeps the existing thread text when found.
function liveThreadEntries(prompt, header) {
  const entries = [];
  for (const line of promptSection(prompt, header).split(/\r?\n/u)) {
    const match = /^- (thread:\d+): (.*?) \| objective: (.*?) \| lead: (.*?)(?: \||$)/u.exec(line);
    if (!match) continue;
    if (entries.some((entry) => entry.id === match[1])) continue;
    entries.push({
      id: match[1],
      title: match[2],
      objective: match[3],
      lead: match[4],
      inPlay: line.includes("| inPlay: yes"),
      raw: line,
    });
  }
  return entries;
}

function replanOutputFor(messages) {
  const prompt = lastUserText(messages);
  const entries = liveThreadEntries(prompt, "Live threads:");
  if (entries.length === 0) {
    return {
      threads: [
        {
          title: "Keep the harbor open",
          objective: "Follow the strongest clue in the harbor.",
          lead: "A watchful neighbor at the quay",
          secret: "A hidden hand still works against the harbor.",
          turn: "The neighbor names the hand behind the harbor debts.",
          conclusion: "The neighbor offers proof against the hand if you protect the quay.",
        },
      ],
      pressures: [
        {
          name: "The Harbor Watch",
          goal: "Close the quay before the next tide.",
          sign: "Watch lanterns gather at the harbor mouth.",
          consequence: "The quay closes and the harbor is sealed.",
          moves: [
            "Watch lanterns line the quay.",
            "The harbor gate closes.",
            "Boats are held at the mole.",
            "The quay closes and the harbor is sealed.",
          ],
        },
      ],
    };
  }
  return {
    threads: entries.slice(0, 3).map((entry) => ({
      id: entry.id,
      title: entry.title,
      objective: entry.objective,
      lead: entry.lead,
    })),
  };
}

function chapterReplanPayload(messages) {
  const oldSides = liveThreadEntries(lastUserText(messages), "Live side threads:").filter(
    (entry) => entry.inPlay,
  );
  return {
    hook: SCRIPTED_CHAPTER_PLAN.hook,
    threads: SCRIPTED_CHAPTER_PLAN.threads.map((thread) => ({ ...thread })),
    pressures: SCRIPTED_CHAPTER_PLAN.pressures.map((pressure) => ({
      ...pressure,
      moves: [...pressure.moves],
    })),
    dropped: oldSides.map((entry) => ({ id: entry.id, outcome: "The lock chain holds through the night." })),
  };
}

function storyPlanPayload(messages) {
  const oldSides = liveThreadEntries(lastUserText(messages), "Old side threads:");
  return {
    hook: SCRIPTED_STORY_PLAN.hook,
    opening: SCRIPTED_STORY_PLAN.opening,
    storyChapters: SCRIPTED_STORY_PLAN.storyChapters,
    threads: SCRIPTED_STORY_PLAN.threads.map((thread) => ({ ...thread })),
    pressures: SCRIPTED_STORY_PLAN.pressures.map((pressure) => ({
      ...pressure,
      moves: [...pressure.moves],
    })),
    dropped: oldSides.map((entry) => ({ id: entry.id, outcome: "That harbor thread settles for now." })),
  };
}

function storyCloseRecords(messages) {
  const section = promptSection(lastUserText(messages), "Live threads (lookup labels only):");
  const match = /^- (thread:\d+):/mu.exec(section);
  return {
    ...STORY_CLOSE_RECORDS,
    ...(match ? { closedThreads: [match[1]] } : {}),
  };
}

function responseContentFor({ callKind, scenario, kindIndex, resolution, messages }) {
  if (callKind === "plan") {
    return JSON.stringify(scenario === "storyPlan" ? storyPlanPayload(messages) : SCRIPTED_PLAN);
  }
  if (callKind === "replan") {
    return JSON.stringify(
      scenario === "chapterReplan" ? chapterReplanPayload(messages) : replanOutputFor(messages),
    );
  }
  if (callKind === "pitch") return JSON.stringify(pitchOutputFor(scenario));
  if (callKind === "guided") {
    return JSON.stringify(scenario === "guidedRefine" ? SCRIPTED_GUIDED.refine : SCRIPTED_GUIDED.propose);
  }
  if (scenario === "rollResolution") {
    if (callKind === "narrator") {
      if (resolution?.band === "success" || resolution?.band === "critical_success") {
        return SCRIPTED_PROSE.rollSuccess;
      }
      return SCRIPTED_PROSE.rollMiss;
    }
    if (callKind === "records") return JSON.stringify(ROLL_RECORDS);
    return null;
  }
  if (scenario === "backOffResolution") {
    if (callKind === "narrator") return SCRIPTED_PROSE.backOff;
    if (callKind === "records") return JSON.stringify(BACK_OFF_RECORDS);
    return null;
  }
  if (scenario === "opening") return openingContent(callKind);
  if (scenario === "act1") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.act1;
    if (callKind === "records") return JSON.stringify(ACT1_RECORDS);
    return null;
  }
  if (scenario === "act2") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.act2;
    if (callKind === "records") return JSON.stringify(ACT2_RECORDS);
    return null;
  }
  if (scenario === "checkRoll") {
    if (callKind === "decision") return decisionContent("checkRoll");
    if (callKind === "narrator") return SCRIPTED_PROSE.checkRoll;
    if (callKind === "records") return JSON.stringify(CHECK_ROLL_RECORDS);
    return null;
  }
  if (scenario === "checkBackOff") {
    if (callKind === "decision") return decisionContent("checkBackOff");
    if (callKind === "narrator") return SCRIPTED_PROSE.checkBackOff;
    if (callKind === "records") return JSON.stringify(CHECK_BACK_OFF_RECORDS);
    return null;
  }
  if (scenario === "checkForced") {
    if (callKind === "decision") return decisionContent("checkForced");
    if (callKind === "narrator") return SCRIPTED_PROSE.checkForced;
    if (callKind === "records") return JSON.stringify(CHECK_FORCED_RECORDS);
    return null;
  }
  if (scenario === "checkInstant") {
    if (callKind === "decision") return decisionContent("checkInstant");
    return null;
  }
  if (scenario === "historyCheck") {
    if (callKind === "decision") return decisionContent("historyCheck");
    if (callKind === "narrator") {
      return kindIndex === 1 ? SCRIPTED_PROSE.historyCheck : SCRIPTED_PROSE.historyRegenerate;
    }
    if (callKind === "records") {
      return JSON.stringify(kindIndex === 1 ? HISTORY_CHECK_RECORDS : HISTORY_REGENERATE_RECORDS);
    }
    return null;
  }
  if (scenario === "historyFresh") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.historyFresh;
    if (callKind === "records") return JSON.stringify(HISTORY_FRESH_RECORDS);
    return null;
  }
  if (scenario === "recordsFail") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.recordsFail;
    if (callKind === "records") return INVALID_RECORDS_TEXT;
    return null;
  }
  if (scenario === "dueKnows") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.dueKnows;
    if (callKind === "records") return JSON.stringify(DUE_KNOWS_RECORDS);
    return null;
  }
  if (scenario === "storyIdle") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.storyIdle;
    if (callKind === "records") return JSON.stringify(STORY_IDLE_RECORDS);
    return null;
  }
  if (scenario === "storyClose") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.storyClose;
    if (callKind === "records") return JSON.stringify(storyCloseRecords(messages));
    return null;
  }
  if (scenario === "storyNew") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.storyNew;
    if (callKind === "records") return JSON.stringify(STORY_NEW_RECORDS);
    return null;
  }
  if (scenario === "speakerAct") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.speakerAct;
    if (callKind === "records") return JSON.stringify(SPEAKER_ACT_RECORDS);
    return null;
  }
  if (scenario === "speakerUnsupported") {
    if (callKind === "decision") return decisionContent(null);
    if (callKind === "narrator") return SCRIPTED_PROSE.speakerUnsupported;
    if (callKind === "records") return JSON.stringify(SPEAKER_ACT_RECORDS);
    return null;
  }
  return null;
}

// Default speaker reply: one valid strict-parser line per quote marker in the
// user message. The first quote is attributed to you and the rest to the
// first candidate, so an enabled speaker connection succeeds cleanly unless a
// flow scripts a specific reply with setSpeakerReply.
function defaultSpeakerContent(messages) {
  const user = lastUserText(messages);
  const candidateIds = [...user.matchAll(/^\s+(npc:\d+) = /gmu)].map((match) => match[1]);
  const lines = [];
  for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
    const q = Number(match[1]);
    const speaker = q === 1 ? "you" : (candidateIds[0] ?? "unknown");
    lines.push(`q${q}: ${speaker}, neutral`);
  }
  return lines.join("\n");
}

export async function startScriptedProvider(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const calls = [];
  const scenarioCalls = new Map();
  const kindCalls = new Map();
  const sockets = new Set();
  // Speaker call control. Flows hold speaker replies open with
  // holdSpeakerCalls and free them with releaseSpeakerCalls, and script
  // specific replies with setSpeakerReply. Both are deterministic: no fixed
  // sleeps are involved.
  const speakerControl = { hold: false, replyFor: null };
  const speakerHolds = new Set();
  // Narrator hold/release and optional non-speaker reply override for bounded
  // browser proofs (same hold-until-release pattern as speakerControl).
  const narratorControl = { hold: false };
  const narratorHolds = new Set();
  // Generic named hold controls. A flow registers a hold with holdCalls(name,
  // matcher); every call whose {scenario, callKind, marker} matches the
  // matcher stays pending until releaseCalls(name) frees it. This replaces the
  // old fixed delayMs/phaseDelayMs sleeps: the browser proof observes the
  // phase while the call is held, then releases immediately. No fixed sleeps
  // make Planning/Writing/Deciding/Recording phases visible.
  const holdRules = new Map();
  const genericHolds = new Set();
  let nextHoldId = 1;
  let replyOverride = null;
  let nextCallId = 1;

  function nextScenarioCall(scenario) {
    const value = (scenarioCalls.get(scenario) ?? 0) + 1;
    scenarioCalls.set(scenario, value);
    return value;
  }

  function nextKindCall(scenario, callKind) {
    const key = `${scenario}:${callKind}`;
    const value = (kindCalls.get(key) ?? 0) + 1;
    kindCalls.set(key, value);
    return value;
  }

  function finishCall(call, outcome) {
    if (call.outcome !== "pending") return;
    call.outcome = outcome;
    call.aborted = outcome === "aborted";
    call.finishedAt = new Date().toISOString();
    call.durationMs = Math.max(0, Date.now() - call.startedMs);
  }

  // Holds a response open until the matching named hold is released or the
  // connection closes. The call stays pending in the log while held. Used by
  // the generic named hold controls (holdCalls/releaseCalls).
  function waitForGenericRelease(response, call, ruleName) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        genericHolds.delete(entry);
        response.off("close", onClose);
        if (outcome === "aborted") finishCall(call, "aborted");
        resolve(outcome);
      };
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = {
        ruleName,
        callInfo: { scenario: call.scenario, callKind: call.callKind, marker: call.marker },
        release: () => settle("completed"),
        cancel: () => settle("aborted"),
      };
      genericHolds.add(entry);
      response.on("close", onClose);
    });
  }

  // Holds a speaker response open until releaseSpeakerCalls frees it or the
  // connection closes. The call stays pending in the log while held.
  function waitForSpeakerRelease(response, call) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        speakerHolds.delete(entry);
        response.off("close", onClose);
        if (outcome === "aborted") finishCall(call, "aborted");
        resolve(outcome);
      };
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = {
        release: () => settle("completed"),
        cancel: () => settle("aborted"),
      };
      speakerHolds.add(entry);
      response.on("close", onClose);
    });
  }

  function waitForNarratorRelease(response, call) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        narratorHolds.delete(entry);
        response.off("close", onClose);
        if (outcome === "aborted") finishCall(call, "aborted");
        resolve(outcome);
      };
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = {
        release: () => settle("completed"),
        cancel: () => settle("aborted"),
      };
      narratorHolds.add(entry);
      response.on("close", onClose);
    });
  }

  // Returns the name of the first registered hold rule whose matcher accepts
  // this call, or null when no rule matches. Rules are checked in
  // registration order so the first matching rule wins.
  function matchingHoldRule({ scenario, callKind, marker }) {
    for (const [name, matcher] of holdRules) {
      if (matcher({ scenario, callKind, marker })) return name;
    }
    return null;
  }

  async function handleChatCompletions(request, response) {
    const body = await readJsonBody(request);
    const messages = body?.messages;
    const callKind = classifyCall(messages);
    const marker = markerForMessages(messages);
    // Speaker calls never run prose resolution detection: their user message
    // holds story prose, which must not reroute the scenario.
    const resolution = callKind === "speaker" ? null : detectResolution(messages);
    const scenario = scenarioFor({ callKind, marker, resolution, messages });
    const callNumber = nextScenarioCall(scenario);
    const kindIndex = nextKindCall(scenario, callKind);
    const signals = promptSignals(messages, resolution);
    const call = {
      id: nextCallId,
      scenario,
      callKind,
      marker: marker ?? null,
      isRepair: signals.repair,
      outcome: "pending",
      aborted: false,
      startedAt: new Date().toISOString(),
      startedMs: Date.now(),
      finishedAt: null,
      durationMs: null,
      requestIndex: callNumber,
      kindIndex,
      signals,
    };
    nextCallId += 1;
    calls.push(call);

    const holdRuleName = matchingHoldRule({ scenario, callKind, marker });
    if (holdRuleName !== null) {
      const outcome = await waitForGenericRelease(response, call, holdRuleName);
      if (outcome === "aborted") return;
    }

    const content =
      callKind === "speaker"
        ? typeof speakerControl.replyFor === "function"
          ? speakerControl.replyFor(messages)
          : defaultSpeakerContent(messages)
        : responseContentFor({ callKind, scenario, kindIndex, resolution, messages });
    // A held speaker reply stays open until the flow releases it, so the
    // proof can assert the Turn commits and plain prose appears first.
    if (callKind === "speaker" && speakerControl.hold) {
      const outcome = await waitForSpeakerRelease(response, call);
      if (outcome === "aborted") return;
    }
    let finalContent = content;
    if (callKind !== "speaker" && replyOverride) {
      const custom = replyOverride({ callKind, scenario, marker, kindIndex, messages });
      if (custom !== undefined) finalContent = custom;
    }
    if (finalContent === null) {
      const status = scenario === "unknown" ? 400 : 500;
      const sent = sendJson(response, status, {
        error: { message: "The scripted provider has no reply for this call.", type: "server_error" },
      });
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }
    if (callKind === "narrator" && narratorControl.hold) {
      const outcome = await waitForNarratorRelease(response, call);
      if (outcome === "aborted") return;
    }
    const sent = sendJson(response, 200, completionBody(finalContent, call.id));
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

  function snapshotCall(call) {
    return {
      id: call.id,
      scenario: call.scenario,
      callKind: call.callKind,
      marker: call.marker,
      isRepair: call.isRepair,
      outcome: call.outcome,
      aborted: call.aborted,
      startedAt: call.startedAt,
      finishedAt: call.finishedAt,
      durationMs: call.durationMs,
      requestIndex: call.requestIndex,
      kindIndex: call.kindIndex,
      signals: { ...call.signals },
    };
  }

  return {
    host,
    port,
    baseUrl: `http://${host}:${port}`,
    model: SCRIPTED_MODEL_ID,
    getCalls() {
      return calls.map(snapshotCall);
    },
    callsSince(index) {
      return calls.slice(index).map(snapshotCall);
    },
    totalCalls() {
      return calls.length;
    },
    callsForScenario(scenario) {
      return calls.filter((call) => call.scenario === scenario).map(snapshotCall);
    },
    // Generic named hold controls. holdCalls(name, matcher) registers a rule:
    // every call whose {scenario, callKind, marker} matches stays pending
    // until releaseCalls(name) frees it. The browser proof observes the phase
    // while held, then releases immediately — no fixed sleeps.
    holdCalls(name, matcher) {
      holdRules.set(String(name), matcher);
    },
    releaseCalls(name) {
      const key = String(name);
      holdRules.delete(key);
      for (const entry of [...genericHolds]) {
        if (entry.ruleName === key) entry.release();
      }
    },
    releaseAllCalls() {
      holdRules.clear();
      for (const entry of [...genericHolds]) entry.release();
    },
    heldCalls() {
      return [...genericHolds].map((entry) => ({ ruleName: entry.ruleName, ...entry.callInfo }));
    },
    // Speaker call control for the browser proof. Holding keeps speaker
    // replies open until release; setSpeakerReply scripts the reply content.
    holdSpeakerCalls() {
      speakerControl.hold = true;
    },
    releaseSpeakerCalls() {
      speakerControl.hold = false;
      for (const entry of [...speakerHolds]) entry.release();
    },
    setSpeakerReply(replyFor) {
      speakerControl.replyFor = typeof replyFor === "function" ? replyFor : null;
    },
    clearSpeakerReply() {
      speakerControl.replyFor = null;
    },
    holdNarratorCalls() {
      narratorControl.hold = true;
    },
    releaseNarratorCalls() {
      narratorControl.hold = false;
      for (const entry of [...narratorHolds]) entry.release();
    },
    setReplyOverride(replyFor) {
      replyOverride = typeof replyFor === "function" ? replyFor : null;
    },
    clearReplyOverride() {
      replyOverride = null;
    },
    summary() {
      const byScenario = {};
      const byCallKind = {};
      for (const call of calls) {
        const scenarioEntry = (byScenario[call.scenario] ??= {
          calls: 0,
          completed: 0,
          aborted: 0,
          pending: 0,
        });
        scenarioEntry.calls += 1;
        const kindEntry = (byCallKind[call.callKind] ??= {
          calls: 0,
          completed: 0,
          aborted: 0,
          pending: 0,
        });
        kindEntry.calls += 1;
        if (call.outcome === "completed") {
          scenarioEntry.completed += 1;
          kindEntry.completed += 1;
        } else if (call.outcome === "aborted") {
          scenarioEntry.aborted += 1;
          kindEntry.aborted += 1;
        } else {
          scenarioEntry.pending += 1;
          kindEntry.pending += 1;
        }
      }
      return {
        totalCalls: calls.length,
        byScenario,
        byCallKind,
        activeHoldRules: [...holdRules.keys()],
        pendingHolds: genericHolds.size,
      };
    },
    async close() {
      for (const entry of [...genericHolds]) entry.cancel();
      for (const entry of [...speakerHolds]) entry.cancel();
      for (const entry of [...narratorHolds]) entry.cancel();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      return true;
    },
  };
}
