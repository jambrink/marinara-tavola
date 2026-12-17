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
  act1: "[tavola-scripted:act1]",
  act2: "[tavola-scripted:act2]",
  checkRoll: "[tavola-scripted:check-roll]",
  checkBackOff: "[tavola-scripted:check-back-off]",
  historyCheck: "[tavola-scripted:history-check]",
  historyFresh: "[tavola-scripted:history-fresh]",
  recordsFail: "[tavola-scripted:records-fail]",
});

const MARKER_SCENARIOS = new Map([
  ["opening", "opening"],
  ["delay", "opening"],
  ["act1", "act1"],
  ["act2", "act2"],
  ["check-roll", "checkRoll"],
  ["check-back-off", "checkBackOff"],
  ["history-check", "historyCheck"],
  ["history-fresh", "historyFresh"],
  ["records-fail", "recordsFail"],
]);

export const SCRIPTED_DECISIONS = Object.freeze({
  checkRoll: Object.freeze({
    tier: "risky",
    stake: "Cross the flooded stair to the lantern tower before the tide turns.",
    onCost: "Reach the tower door, but drop the brass key into the surge.",
    onMiss: "The surge knocks Mara back to the quay and the tower stair stays out of reach.",
    pressureId: "pressure:2",
  }),
  checkBackOff: Object.freeze({
    tier: "easy",
    stake: "Slip past the lock keeper along the dark stair.",
    onCost: "Get past the keeper, but leave the lantern behind.",
    onMiss: "The lock keeper bars the stair and calls for the warden.",
    pressureId: "pressure:3",
  }),
  historyCheck: Object.freeze({
    tier: "hard",
    stake: "Search the tower stair for the spare key before the water climbs.",
    onCost: "Find the spare key, but leave the tower door unlatched.",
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
  rollCost:
    "The flooded stair holds long enough to reach the tower door. The brass key slips from your hand and drops into the surge as you catch the threshold.\n\nThe door opens, and the dark stair behind you disappears under the rising water.",
  rollMiss:
    "The flooded stair gives way under the surge. The brass key slips from your hand and drops into the dark water as the current pushes you back toward the quay.\n\nBack on the stones, the stair rises out of reach while the tide keeps climbing.",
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
  suggestions: [
    { kind: "say", text: "Ask Nerissa what she saw at the tower." },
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
  suggestions: [
    { kind: "say", text: "Ask Sister Halden why the lock chain matters." },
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
  },
  npcs: [],
  quests: [{ op: "update", id: "quest:2", changes: { status: "active" } }],
  facts: [{ op: "close", id: "fact:1" }],
  pressures: [],
  suggestions: [
    { kind: "do", text: "Follow the chain back to the ferry rope." },
    { kind: "say", text: "Ask Nerissa to watch the tower window." },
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
    { kind: "say", text: "Ask Nerissa to hold the lantern steady." },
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
    { kind: "say", text: "Ask Bram who holds the lock house keys." },
    { kind: "do", text: "Check the chain beside the tower stair." },
  ],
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
    { kind: "say", text: "Ask Nerissa for another way to the tower." },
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
    { kind: "say", text: "Ask Bram about the lamp in the tower." },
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

export const SCRIPTED_RECORDS = Object.freeze({
  opening: OPENING_RECORDS,
  act1: ACT1_RECORDS,
  act2: ACT2_RECORDS,
  checkRoll: CHECK_ROLL_RECORDS,
  checkBackOff: CHECK_BACK_OFF_RECORDS,
  roll: ROLL_RECORDS,
  backOff: BACK_OFF_RECORDS,
  historyCheck: HISTORY_CHECK_RECORDS,
  historyRegenerate: HISTORY_REGENERATE_RECORDS,
  historyFresh: HISTORY_FRESH_RECORDS,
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
  if (system.includes("You decide one thing only")) return "decision";
  if (system.includes("You read one finished turn")) return "records";
  if (system.includes("You are the narrator and game master")) return "narrator";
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
  ["Success", "success"],
  ["Partial success", "cost"],
  ["Miss", "miss"],
]);

function detectResolution(messages) {
  const final = lastUserText(messages);
  if (final.includes("The player pulls back.") || final.includes("The player backed off from the check.")) {
    return { kind: "back_off", band: null };
  }
  const roll =
    final.includes("RESULT (established):") ||
    final.includes("Narrate the outcome. Include the stated cost or miss.") ||
    final.includes("Resolved check:");
  if (!roll) return null;
  const bandMatch = /(?:RESULT \(established\)|Resolved check): (Success|Partial success|Miss)/u.exec(final);
  return { kind: "roll", band: bandMatch ? (RESOLUTION_BAND.get(bandMatch[1]) ?? null) : null };
}

function scenarioFor({ callKind, marker, resolution, messages }) {
  if (resolution) return resolution.kind === "roll" ? "rollResolution" : "backOffResolution";
  if (marker && MARKER_SCENARIOS.has(marker)) return MARKER_SCENARIOS.get(marker);
  if (callKind === "narrator" && lastUserText(messages).includes("Write the opening scene.")) {
    return "opening";
  }
  if (callKind === "records" && joinedPrompt(messages).includes("Turn type: opening")) return "opening";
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

function responseContentFor({ callKind, scenario, kindIndex, resolution }) {
  if (scenario === "rollResolution") {
    if (callKind === "narrator") {
      if (resolution?.band === "success") return SCRIPTED_PROSE.rollSuccess;
      if (resolution?.band === "cost") return SCRIPTED_PROSE.rollCost;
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
  return null;
}

export async function startScriptedProvider(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const delayMs =
    Number.isFinite(options.delayMs) && options.delayMs > 0 ? Math.floor(options.delayMs) : 10_000;
  const phaseDelayMs =
    Number.isFinite(options.phaseDelayMs) && options.phaseDelayMs > 0 ? Math.floor(options.phaseDelayMs) : 0;
  const calls = [];
  const scenarioCalls = new Map();
  const kindCalls = new Map();
  const sockets = new Set();
  const pendingDelays = new Set();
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

  function waitForDelay(response, call, durationMs) {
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
      const timer = setTimeout(() => settle("completed"), durationMs);
      const onClose = () => {
        if (!response.writableEnded) settle("aborted");
      };
      const entry = { cancel: () => settle("aborted") };
      pendingDelays.add(entry);
      response.on("close", onClose);
    });
  }

  function delayForCall({ scenario, callKind, marker, messages }) {
    if (
      scenario === "opening" &&
      callKind === "narrator" &&
      marker === "delay" &&
      lastUserText(messages).includes("Write the opening scene.")
    ) {
      return delayMs;
    }
    if (
      scenario === "act2" &&
      (callKind === "decision" || callKind === "narrator" || callKind === "records")
    ) {
      return phaseDelayMs;
    }
    return 0;
  }

  async function handleChatCompletions(request, response) {
    const body = await readJsonBody(request);
    const messages = body?.messages;
    const callKind = classifyCall(messages);
    const marker = markerForMessages(messages);
    const resolution = detectResolution(messages);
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

    const delayForThisCall = delayForCall({ scenario, callKind, marker, messages });
    if (delayForThisCall > 0) {
      const outcome = await waitForDelay(response, call, delayForThisCall);
      if (outcome === "aborted") return;
    }

    const content = responseContentFor({ callKind, scenario, kindIndex, resolution });
    if (content === null) {
      const status = scenario === "unknown" ? 400 : 500;
      const sent = sendJson(response, status, {
        error: { message: "The scripted provider has no reply for this call.", type: "server_error" },
      });
      finishCall(call, sent ? "completed" : "aborted");
      return;
    }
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
    delayMs,
    phaseDelayMs,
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
        delayMs,
        phaseDelayMs,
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
