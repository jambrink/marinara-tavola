import type { Notice } from "../core/notices.ts";
import type { ValidatedBeat, ValidatedChoice } from "../core/response.ts";
import type { TurnDocument, TurnModelUsage } from "../core/turn.ts";
import type {
  WorldFact,
  WorldNpc,
  WorldPressure,
  WorldQuest,
  WorldScene,
  WorldSnapshot,
} from "../core/world.ts";

export interface TurnModelView {
  modelName: string;
  providerImplementation: string;
  usage: TurnModelUsage;
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
}

// Public snapshot DTO. Plans, keys, counters, and private state stay out of
// client responses. Every field is selected from an explicit allow-list.
export interface PublicNpcView {
  id: string;
  name: string;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  status: string;
}

export interface PublicQuestView {
  id: string;
  title: string;
  kind: WorldQuest["kind"];
  status: WorldQuest["status"];
  objective: string;
  stakes?: string;
  giverId?: string;
  involvedIds: string[];
  pressureId?: string;
}

export interface PublicPressureView {
  id: string;
  name: string;
  sign: string;
  status: WorldPressure["status"];
  clock: { segments: number; filled: number };
  cadence: number;
  actorId?: string;
}

export interface PublicFactView {
  id: string;
  text: string;
  kind?: WorldFact["kind"];
  aboutId?: string;
  status: WorldFact["status"];
}

export interface PublicSceneView {
  location: string;
  presentIds: string[];
}

export interface PublicWorldSnapshot {
  schemaVersion: number;
  rulesVersion: number;
  storyPoint: number;
  npcs: PublicNpcView[];
  quests: PublicQuestView[];
  pressures: PublicPressureView[];
  facts: PublicFactView[];
  scene: PublicSceneView;
}

export interface TurnView {
  id: string;
  campaignId: string;
  parentId: null;
  kind: "opening";
  requestId: string;
  requestHash: string;
  storyPoint: number;
  rulesVersion: number;
  createdAt: string;
  beats: ValidatedBeat[];
  recap: string;
  choices: ValidatedChoice[];
  notices: Notice[];
  stateAfter: PublicWorldSnapshot;
  model: TurnModelView;
}

function publicNpcView(npc: WorldNpc): PublicNpcView {
  return {
    id: npc.id,
    name: npc.name,
    ...(npc.role !== undefined ? { role: npc.role } : {}),
    ...(npc.summary !== undefined ? { summary: npc.summary } : {}),
    ...(npc.appearance !== undefined ? { appearance: npc.appearance } : {}),
    ...(npc.speech !== undefined ? { speech: npc.speech } : {}),
    status: npc.status,
  };
}

function publicQuestView(quest: WorldQuest): PublicQuestView {
  return {
    id: quest.id,
    title: quest.title,
    kind: quest.kind,
    status: quest.status,
    objective: quest.objective,
    ...(quest.stakes !== undefined ? { stakes: quest.stakes } : {}),
    ...(quest.giverId !== undefined ? { giverId: quest.giverId } : {}),
    involvedIds: [...quest.involvedIds],
    ...(quest.pressureId !== undefined ? { pressureId: quest.pressureId } : {}),
  };
}

function publicPressureView(pressure: WorldPressure): PublicPressureView {
  return {
    id: pressure.id,
    name: pressure.name,
    sign: pressure.sign,
    status: pressure.status,
    clock: { segments: pressure.clock.segments, filled: pressure.clock.filled },
    cadence: pressure.cadence,
    ...(pressure.actorId !== undefined ? { actorId: pressure.actorId } : {}),
  };
}

function publicFactView(fact: WorldFact): PublicFactView {
  return {
    id: fact.id,
    text: fact.text,
    ...(fact.kind !== undefined ? { kind: fact.kind } : {}),
    ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
    status: fact.status,
  };
}

function publicSceneView(scene: WorldScene): PublicSceneView {
  return {
    location: scene.location,
    presentIds: [...scene.presentIds],
  };
}

function publicSnapshotView(snapshot: WorldSnapshot): PublicWorldSnapshot {
  return {
    schemaVersion: snapshot.schemaVersion,
    rulesVersion: snapshot.rulesVersion,
    storyPoint: snapshot.storyPoint,
    npcs: snapshot.npcs.map(publicNpcView),
    quests: snapshot.quests.map(publicQuestView),
    pressures: snapshot.pressures.map(publicPressureView),
    facts: snapshot.facts.map(publicFactView),
    scene: publicSceneView(snapshot.scene),
  };
}

export function turnView(turn: TurnDocument): TurnView {
  return {
    id: turn.id,
    campaignId: turn.campaignId,
    parentId: turn.parentId,
    kind: turn.kind,
    requestId: turn.requestId,
    requestHash: turn.requestHash,
    storyPoint: turn.storyPoint,
    rulesVersion: turn.rulesVersion,
    createdAt: turn.createdAt,
    beats: turn.response.beats.map((beat) => ({ ...beat })),
    recap: turn.response.recap,
    choices: turn.response.choices.map((choice) => ({ ...choice })),
    notices: turn.notices.map((notice) => ({ ...notice })),
    stateAfter: publicSnapshotView(turn.stateAfter),
    model: {
      modelName: turn.model.modelName,
      providerImplementation: turn.model.providerImplementation,
      usage: { ...turn.model.usage },
      latencyMs: turn.model.latencyMs,
      finishReason: turn.model.finishReason,
      repairAttempted: turn.model.repairAttempted,
      repairSucceeded: turn.model.repairSucceeded,
    },
  };
}
