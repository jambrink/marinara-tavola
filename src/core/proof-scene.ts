export const PROBE_MODES = ["opening", "turn"] as const;
export type ProbeMode = (typeof PROBE_MODES)[number];

export const PLAYER_REF = "player";

export interface ProofSceneNpc {
  id: string;
  name: string;
  role: string;
  summary: string;
  appearance: string;
  speech: string;
  want: string;
  nextAction: string;
  status: string;
}

export interface ProofSceneQuest {
  id: string;
  title: string;
  kind: "main" | "side" | "personal";
  objective: string;
  stakes: string;
  giver: string;
  involved: readonly string[];
  status: "offered" | "active" | "resolved" | "failed" | "abandoned";
}

export interface ProofScenePressure {
  id: string;
  name: string;
  goal: string;
  nextMove: string;
  sign: string;
  consequence: string;
  actor: string;
  status: "active" | "resolved" | "dormant";
}

export interface ProofSceneFact {
  id: string;
  text: string;
  kind: string;
  about: string;
}

export interface ProofScene {
  npcs: readonly ProofSceneNpc[];
  quests: readonly ProofSceneQuest[];
  pressures: readonly ProofScenePressure[];
  facts: readonly ProofSceneFact[];
  scene: {
    location: string;
    present: readonly string[];
  };
}

// In-memory proof scene for the turn probe mode only. It is not persisted,
// reduced, or written to campaign documents.
export const PROOF_SCENE: ProofScene = Object.freeze({
  npcs: Object.freeze([
    Object.freeze({
      id: "npc:1",
      name: "Ferryman",
      role: "Ferry guide",
      summary: "An anxious ferryman who knows the east channel.",
      appearance: "Rain-soaked coat and a broken lantern.",
      speech: "Soft and hesitant.",
      want: "Find his missing brother.",
      nextAction: "Check the east dock at dawn.",
      status: "active",
    }),
    Object.freeze({
      id: "npc:2",
      name: "Lock Warden",
      role: "Gate official",
      summary: "A tired warden who enforces the Lock Guild rules.",
      appearance: "Grey uniform and a brass key ring.",
      speech: "Short and formal.",
      want: "Keep the gates closed until the inspector arrives.",
      nextAction: "Inspect the south lock.",
      status: "active",
    }),
  ]),
  quests: Object.freeze([
    Object.freeze({
      id: "quest:1",
      title: "Open the east lock",
      kind: "main",
      objective: "Find the lock key and open the east gate.",
      stakes: "The lower district floods by dawn.",
      giver: "npc:1",
      involved: Object.freeze(["npc:1", "npc:2"]),
      status: "active",
    }),
  ]),
  pressures: Object.freeze([
    Object.freeze({
      id: "pressure:1",
      name: "Lock Guild",
      goal: "Keep the river gates closed.",
      nextMove: "Send a patrol to the east dock.",
      sign: "Hooded lanterns move along the quay.",
      consequence: "The lower district is sealed and floods.",
      actor: "npc:2",
      status: "active",
    }),
  ]),
  facts: Object.freeze([
    Object.freeze({
      id: "fact:1",
      text: "The ferryman fears the Lock Guild.",
      kind: "revelation",
      about: "npc:1",
    }),
    Object.freeze({
      id: "fact:2",
      text: "The player owes the lock warden one favor.",
      kind: "debt",
      about: PLAYER_REF,
    }),
  ]),
  scene: Object.freeze({
    location: "East dock of the flooded river city",
    present: Object.freeze(["npc:1", "npc:2"]),
  }),
});

export const PROOF_SCENE_EXISTING = Object.freeze({
  npcs: Object.freeze({
    "npc:1": Object.freeze({ status: "active" }),
    "npc:2": Object.freeze({ status: "active" }),
  }),
  quests: Object.freeze({
    "quest:1": Object.freeze({ status: "active" }),
  }),
  pressures: Object.freeze({
    "pressure:1": Object.freeze({ status: "active" }),
  }),
  facts: Object.freeze({
    "fact:1": Object.freeze({}),
    "fact:2": Object.freeze({}),
  }),
});
