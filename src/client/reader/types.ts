import type { PublicCheckView } from "../../core/check.ts";
import type { ActActionKind } from "../../core/limits.ts";
import type { ReaderHereNowView } from "../../core/reader.ts";
import type { TurnKind, TurnRoll } from "../../core/turn.ts";
import type { WorldTime } from "../../core/world.ts";

// Local structural mirrors of the reader wire format. The client cannot import
// the server view module, so these types restate the reader page shape against
// shared core types. The server validates the stored shape; the parser below
// only checks that a response can be rendered.

export interface ReaderTurnActionView {
  kind: ActActionKind;
  text: string;
}

export interface ReaderSceneView {
  location: string;
  presentIds: string[];
  time: WorldTime;
}

export interface ReaderStoryView {
  number: number;
  chapter: number;
  chapters: number;
  ended: boolean;
}

export interface ReaderChapterCardView {
  chapter: number;
  story: number;
  storyChapter: number;
  storyEnd: boolean;
  title: string;
  recaps: string[];
  choice: string | null;
}

export interface ReaderPersonPositionView {
  npcId: string;
  paragraphIndex: number;
  kind: "introduced" | "arrives";
  label: string;
}

export interface ReaderTurnView {
  id: string;
  parentId: string | null;
  kind: TurnKind;
  storyPoint: number;
  createdAt: string;
  action: ReaderTurnActionView | null;
  prose: string;
  recap: string;
  check: PublicCheckView | null;
  roll: TurnRoll | null;
  backOff: { checkId: string } | null;
  chapterEnd: number | null;
  chapterCard: ReaderChapterCardView | null;
  scene: ReaderSceneView;
  story: ReaderStoryView;
  hereNow: ReaderHereNowView;
  introductions: ReaderPersonPositionView[];
}

export interface ReaderPage {
  tipTurnId: string | null;
  headTurnId: string | null;
  turns: ReaderTurnView[];
  before: string | null;
  skippedUnreadable: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parsePosition(value: unknown): ReaderPersonPositionView | null {
  if (!isRecord(value)) return null;
  if (typeof value.npcId !== "string" || value.npcId.length === 0) return null;
  if (typeof value.paragraphIndex !== "number" || !Number.isInteger(value.paragraphIndex)) return null;
  if (value.paragraphIndex < 0) return null;
  if (value.kind !== "introduced" && value.kind !== "arrives") return null;
  if (typeof value.label !== "string" || value.label.length === 0) return null;
  return {
    npcId: value.npcId,
    paragraphIndex: value.paragraphIndex,
    kind: value.kind,
    label: value.label,
  };
}

function parseTurn(value: unknown): ReaderTurnView | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  if (!isNullableString(value.parentId)) return null;
  if (typeof value.kind !== "string") return null;
  if (typeof value.storyPoint !== "number" || !Number.isInteger(value.storyPoint)) return null;
  if (typeof value.createdAt !== "string") return null;
  if (typeof value.prose !== "string") return null;
  if (typeof value.recap !== "string") return null;
  if (value.action !== null && !isRecord(value.action)) return null;
  if (value.check !== null && !isRecord(value.check)) return null;
  if (value.roll !== null && !isRecord(value.roll)) return null;
  if (value.backOff !== null && !isRecord(value.backOff)) return null;
  if (value.chapterEnd !== null && typeof value.chapterEnd !== "number") return null;
  if (value.chapterCard !== null && !isRecord(value.chapterCard)) return null;
  if (!isRecord(value.scene)) return null;
  if (typeof value.scene.location !== "string") return null;
  if (!Array.isArray(value.scene.presentIds)) return null;
  if (!isRecord(value.scene.time)) return null;
  if (!isRecord(value.story)) return null;
  if (!isRecord(value.hereNow)) return null;
  if (!Array.isArray(value.hereNow.people)) return null;
  if (!Array.isArray(value.hereNow.quests)) return null;
  if (!Array.isArray(value.hereNow.learned)) return null;
  if (!Array.isArray(value.hereNow.carrying)) return null;
  if (!Array.isArray(value.introductions)) return null;
  const introductions: ReaderPersonPositionView[] = [];
  for (const raw of value.introductions) {
    const position = parsePosition(raw);
    if (position === null) return null;
    introductions.push(position);
  }
  return value as unknown as ReaderTurnView;
}

// Light structural guard for the reader page payload. Returns null when the
// response cannot be rendered.
export function parseReaderPage(payload: unknown): ReaderPage | null {
  if (!isRecord(payload)) return null;
  if (!isNullableString(payload.tipTurnId)) return null;
  if (!isNullableString(payload.headTurnId)) return null;
  if (payload.before !== null && typeof payload.before !== "string") return null;
  if (typeof payload.skippedUnreadable !== "number" || !Number.isInteger(payload.skippedUnreadable)) {
    return null;
  }
  if (payload.skippedUnreadable < 0) return null;
  if (!Array.isArray(payload.turns)) return null;
  const turns: ReaderTurnView[] = [];
  for (const raw of payload.turns) {
    const turn = parseTurn(raw);
    if (turn === null) return null;
    turns.push(turn);
  }
  return {
    tipTurnId: payload.tipTurnId,
    headTurnId: payload.headTurnId,
    turns,
    before: payload.before,
    skippedUnreadable: payload.skippedUnreadable,
  };
}
