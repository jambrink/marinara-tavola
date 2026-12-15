// Deterministic OpenAI-compatible provider for the stock-Engine platform proof.
// It serves POST /v1/chat/completions and GET /v1/models on loopback and picks a
// canned reply from a marker in the campaign premise that the Engine sends in the
// prompt. It uses Node http only and keeps no prompt text in its call log.

import { createServer } from "node:http";

export const SCRIPTED_MODEL_ID = "tavola-scripted";

export const SCRIPTED_MARKERS = Object.freeze({
  opening: "[tavola-scripted:opening]",
  delay: "[tavola-scripted:delay]",
  invalid: "[tavola-scripted:invalid]",
  act1: "[tavola-scripted:act1]",
  act2: "[tavola-scripted:act2]",
});

const SCRIPTED_SCENARIOS = new Set(["opening", "delay", "invalid", "act1", "act2"]);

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

const INVALID_RESPONSES = [
  JSON.stringify({ beats: [], recap: "", choices: [], changes: {} }),
  JSON.stringify({ error: "invalid scripted opening" }),
];

const RESPONSE_TEXT_BY_SCENARIO = {
  opening: JSON.stringify(VALID_OPENING_RESPONSE),
  act1: JSON.stringify(VALID_ACT1_RESPONSE),
  act2: JSON.stringify(VALID_ACT2_RESPONSE),
};

export const SCRIPTED_RESPONSES = Object.freeze({
  act1: VALID_ACT1_RESPONSE,
  act2: VALID_ACT2_RESPONSE,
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

// The prompt puts the campaign premise first and the current player action
// later. Recent turns can repeat an earlier action marker, so the last marker
// in the joined prompt selects the scenario.
function scenarioForMessages(messages) {
  const joined = Array.isArray(messages)
    ? messages.map((message) => messageText(message?.content)).join("\n")
    : "";
  const matches = [...joined.matchAll(/\[tavola-scripted:([a-z0-9-]+)\]/gu)];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const name = matches[index]?.[1];
    if (name && SCRIPTED_SCENARIOS.has(name)) return name;
  }
  return "opening";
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
  let nextCallId = 1;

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
    };
    nextCallId += 1;
    calls.push(call);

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
