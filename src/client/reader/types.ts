import type { PublicCheckView } from "../../core/check.ts";
import type { ActActionKind } from "../../core/limits.ts";
import type { ReaderHereNowView } from "../../core/reader.ts";
import type { TurnKind, TurnRoll } from "../../core/turn.ts";
import type { WorldTime } from "../../core/world.ts";

// Local structural mirrors of the reader wire format. The client cannot import
// the server view module, so these types restate the reader page shape against
// shared core types. The server validates the stored shape; the parser below
// validates every nested field the reader and the roll formatter consume, so a
// malformed payload can never reach rendering or formatting code.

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
  // The position Turn's public known state (knownToPlayer). Introduced
  // positions are known by construction; arrival positions carry the arrival
  // Turn's value. A boolean only — never a name or other NPC data.
  known: boolean;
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
  speakerLabels: { q: number; label: string }[];
  bookmarked: boolean;
  bookmarkRevision: number | null;
}

export interface ReaderPage {
  tipTurnId: string | null;
  headTurnId: string | null;
  turns: ReaderTurnView[];
  before: string | null;
  skippedUnreadable: number;
}

const READER_TURN_KINDS: readonly string[] = ["opening", "act", "roll", "back_off"];
const CHECK_BACK_OFF_VALUES: readonly string[] = ["allowed", "none"];
const TIME_PARTS: readonly string[] = ["morning", "afternoon", "evening", "night"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return isNumber(value) && Number.isInteger(value);
}

function parseWorldTime(value: unknown): WorldTime | null {
  if (!isRecord(value)) return null;
  if (!isInteger(value.day) || value.day < 1) return null;
  if (typeof value.part !== "string" || !TIME_PARTS.includes(value.part)) return null;
  return { day: value.day, part: value.part as WorldTime["part"] };
}

function parseNullableWorldTime(value: unknown): WorldTime | null | undefined {
  if (value === null) return null;
  const parsed = parseWorldTime(value);
  return parsed === null ? undefined : parsed;
}

function parseAction(value: unknown): ReaderTurnActionView | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (value.kind !== "say" && value.kind !== "do") return undefined;
  if (typeof value.text !== "string") return undefined;
  return { kind: value.kind, text: value.text };
}

function parseCheckEdge(value: unknown): { label: string; kind: "strength" | "weakness" } | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.label !== "string" || value.label.length === 0) return undefined;
  if (value.kind !== "strength" && value.kind !== "weakness") return undefined;
  return { label: value.label, kind: value.kind };
}

function parseCheck(value: unknown): PublicCheckView | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (value.tier !== null && typeof value.tier !== "string") return undefined;
  if (typeof value.baseTier !== "string" || value.baseTier.length === 0) return undefined;
  const edge = parseCheckEdge(value.edge ?? null);
  if (edge === undefined) return undefined;
  if (typeof value.stake !== "string") return undefined;
  if (typeof value.onMiss !== "string") return undefined;
  if (typeof value.backOff !== "string" || !CHECK_BACK_OFF_VALUES.includes(value.backOff)) {
    return undefined;
  }
  if (value.onBackOff !== undefined && typeof value.onBackOff !== "string") return undefined;
  if (!isRecord(value.percent)) return undefined;
  if (!isNumber(value.percent.success) || !isNumber(value.percent.miss)) return undefined;
  return value as unknown as PublicCheckView;
}

function parseRoll(value: unknown): TurnRoll | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.checkId !== "string" || value.checkId.length === 0) return undefined;
  if (!Array.isArray(value.dice) || value.dice.length === 0) return undefined;
  if (!value.dice.every((die) => isInteger(die) && die >= 1)) return undefined;
  if (!isInteger(value.total)) return undefined;
  if (typeof value.band !== "string" || value.band.length === 0) return undefined;
  return {
    checkId: value.checkId,
    dice: value.dice as number[],
    total: value.total,
    band: value.band as TurnRoll["band"],
  };
}

function parseBackOff(value: unknown): { checkId: string } | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.checkId !== "string" || value.checkId.length === 0) return undefined;
  return { checkId: value.checkId };
}

function parseChapterCard(value: unknown): ReaderChapterCardView | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (!isInteger(value.chapter) || !isInteger(value.story) || !isInteger(value.storyChapter)) {
    return undefined;
  }
  if (typeof value.storyEnd !== "boolean") return undefined;
  if (typeof value.title !== "string") return undefined;
  if (!isStringArray(value.recaps)) return undefined;
  if (!isNullableString(value.choice)) return undefined;
  return value as unknown as ReaderChapterCardView;
}

function parseScene(value: unknown): ReaderSceneView | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.location !== "string") return undefined;
  if (!isStringArray(value.presentIds)) return undefined;
  const time = parseWorldTime(value.time);
  if (time === null) return undefined;
  return { location: value.location, presentIds: value.presentIds, time };
}

function parseStory(value: unknown): ReaderStoryView | undefined {
  if (!isRecord(value)) return undefined;
  if (!isInteger(value.number) || !isInteger(value.chapter) || !isInteger(value.chapters)) {
    return undefined;
  }
  if (typeof value.ended !== "boolean") return undefined;
  return { number: value.number, chapter: value.chapter, chapters: value.chapters, ended: value.ended };
}

function parseHereNowPerson(value: unknown): ReaderHereNowView["people"][number] | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (typeof value.known !== "boolean") return undefined;
  if (typeof value.label !== "string" || value.label.length === 0) return undefined;
  if (value.known === true && (typeof value.name !== "string" || value.name.length === 0)) {
    return undefined;
  }
  if (
    value.known === false &&
    (value.name !== undefined || value.role !== undefined || value.appearance !== undefined)
  ) {
    return undefined;
  }
  if (value.role !== undefined && typeof value.role !== "string") return undefined;
  if (value.appearance !== undefined && typeof value.appearance !== "string") return undefined;
  if (!isStringArray(value.notes)) return undefined;
  return value as unknown as ReaderHereNowView["people"][number];
}

function parseHereNowQuest(value: unknown): ReaderHereNowView["quests"][number] | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (typeof value.title !== "string") return undefined;
  if (typeof value.kind !== "string") return undefined;
  if (typeof value.status !== "string") return undefined;
  if (typeof value.objective !== "string") return undefined;
  if (value.stakes !== undefined && typeof value.stakes !== "string") return undefined;
  const due = parseNullableWorldTime(value.due ?? null);
  if (due === undefined) return undefined;
  const dueShown = value.dueShownStoryPoint === undefined ? null : value.dueShownStoryPoint;
  if (dueShown !== null && (!isInteger(dueShown) || dueShown < 1)) return undefined;
  return {
    id: value.id,
    title: value.title,
    kind: value.kind as ReaderHereNowView["quests"][number]["kind"],
    status: value.status as ReaderHereNowView["quests"][number]["status"],
    objective: value.objective,
    ...(value.stakes !== undefined ? { stakes: value.stakes as string } : {}),
    due,
    dueShownStoryPoint: dueShown,
  };
}

function parseHereNowFact(value: unknown): ReaderHereNowView["learned"][number] | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (typeof value.text !== "string") return undefined;
  if (typeof value.kind !== "string") return undefined;
  if (value.aboutId !== undefined && typeof value.aboutId !== "string") return undefined;
  const due = parseNullableWorldTime(value.due ?? null);
  if (due === undefined) return undefined;
  const dueShown = value.dueShownStoryPoint === undefined ? null : value.dueShownStoryPoint;
  if (dueShown !== null && (!isInteger(dueShown) || dueShown < 1)) return undefined;
  return {
    id: value.id,
    text: value.text,
    kind: value.kind as ReaderHereNowView["learned"][number]["kind"],
    ...(value.aboutId !== undefined ? { aboutId: value.aboutId } : {}),
    due,
    dueShownStoryPoint: dueShown,
  };
}

function parseHereNow(value: unknown): ReaderHereNowView | undefined {
  if (!isRecord(value)) return undefined;
  if (!Array.isArray(value.people) || !Array.isArray(value.quests)) return undefined;
  if (!Array.isArray(value.learned) || !Array.isArray(value.carrying)) return undefined;
  if (!isStringArray(value.carrying)) return undefined;
  const people: ReaderHereNowView["people"] = [];
  for (const raw of value.people) {
    const person = parseHereNowPerson(raw);
    if (person === undefined) return undefined;
    people.push(person);
  }
  const quests: ReaderHereNowView["quests"] = [];
  for (const raw of value.quests) {
    const quest = parseHereNowQuest(raw);
    if (quest === undefined) return undefined;
    quests.push(quest);
  }
  const learned: ReaderHereNowView["learned"] = [];
  for (const raw of value.learned) {
    const fact = parseHereNowFact(raw);
    if (fact === undefined) return undefined;
    learned.push(fact);
  }
  return { people, quests, learned, carrying: value.carrying };
}

function parsePosition(value: unknown): ReaderPersonPositionView | null {
  if (!isRecord(value)) return null;
  if (typeof value.npcId !== "string" || value.npcId.length === 0) return null;
  if (!isInteger(value.paragraphIndex) || value.paragraphIndex < 0) return null;
  if (value.kind !== "introduced" && value.kind !== "arrives") return null;
  if (typeof value.label !== "string" || value.label.length === 0) return null;
  if (typeof value.known !== "boolean") return null;
  return {
    npcId: value.npcId,
    paragraphIndex: value.paragraphIndex,
    kind: value.kind,
    label: value.label,
    known: value.known,
  };
}

function parseTurn(value: unknown): ReaderTurnView | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (!isNullableString(value.parentId)) return undefined;
  if (typeof value.kind !== "string" || !READER_TURN_KINDS.includes(value.kind)) return undefined;
  if (!isInteger(value.storyPoint)) return undefined;
  if (typeof value.createdAt !== "string") return undefined;
  if (typeof value.prose !== "string") return undefined;
  if (typeof value.recap !== "string") return undefined;
  const action = parseAction(value.action ?? null);
  if (action === undefined) return undefined;
  const check = parseCheck(value.check ?? null);
  if (check === undefined) return undefined;
  const roll = parseRoll(value.roll ?? null);
  if (roll === undefined) return undefined;
  const backOff = parseBackOff(value.backOff ?? null);
  if (backOff === undefined) return undefined;
  if (value.chapterEnd !== null && !isInteger(value.chapterEnd)) return undefined;
  const chapterCard = parseChapterCard(value.chapterCard ?? null);
  if (chapterCard === undefined) return undefined;
  const scene = parseScene(value.scene);
  if (scene === undefined) return undefined;
  const story = parseStory(value.story);
  if (story === undefined) return undefined;
  const hereNow = parseHereNow(value.hereNow);
  if (hereNow === undefined) return undefined;
  if (!Array.isArray(value.introductions)) return undefined;
  const introductions: ReaderPersonPositionView[] = [];
  for (const raw of value.introductions) {
    const position = parsePosition(raw);
    if (position === null) return undefined;
    introductions.push(position);
  }
  const speakerLabels: { q: number; label: string }[] = [];
  if (value.speakerLabels !== undefined) {
    if (!Array.isArray(value.speakerLabels)) return undefined;
    for (const raw of value.speakerLabels) {
      if (
        !isRecord(raw) ||
        !isInteger(raw.q) ||
        raw.q < 1 ||
        typeof raw.label !== "string" ||
        raw.label.length === 0
      ) {
        return undefined;
      }
      speakerLabels.push({ q: raw.q, label: raw.label });
    }
  }
  if (typeof value.bookmarked !== "boolean") return undefined;
  const bookmarkRevision =
    value.bookmarkRevision === null || value.bookmarkRevision === undefined
      ? null
      : isInteger(value.bookmarkRevision) && value.bookmarkRevision >= 1
        ? value.bookmarkRevision
        : undefined;
  if (bookmarkRevision === undefined) return undefined;
  if (value.bookmarked && bookmarkRevision === null) return undefined;
  if (!value.bookmarked && bookmarkRevision !== null) return undefined;
  return {
    id: value.id,
    parentId: value.parentId,
    kind: value.kind as TurnKind,
    storyPoint: value.storyPoint,
    createdAt: value.createdAt,
    action,
    prose: value.prose,
    recap: value.recap,
    check,
    roll,
    backOff,
    chapterEnd: value.chapterEnd,
    chapterCard,
    scene,
    story,
    hereNow,
    introductions,
    speakerLabels,
    bookmarked: value.bookmarked,
    bookmarkRevision,
  };
}

// Structural guard for the reader page payload. Returns null when any nested
// field the reader or the roll formatter consumes is malformed, so formatting
// code can never throw on a parsed page.
export function parseReaderPage(payload: unknown): ReaderPage | null {
  if (!isRecord(payload)) return null;
  if (!isNullableString(payload.tipTurnId)) return null;
  if (!isNullableString(payload.headTurnId)) return null;
  if (payload.before !== null && typeof payload.before !== "string") return null;
  if (!isInteger(payload.skippedUnreadable) || payload.skippedUnreadable < 0) return null;
  if (!Array.isArray(payload.turns)) return null;
  const turns: ReaderTurnView[] = [];
  for (const raw of payload.turns) {
    const turn = parseTurn(raw);
    if (turn === undefined) return null;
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
