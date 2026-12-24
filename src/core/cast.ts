import type { PlanThread } from "./world.ts";
import { escapePatternText } from "./text.ts";

// Pure cast helpers shared by Plan parsing and prompts.

export interface CastNpcRef {
  id: string;
  name?: string | null;
}

function countNameLetters(value: string): number {
  return value.match(/\p{L}/gu)?.length ?? 0;
}

function normalizeCastName(name: string): string {
  const lowered = name.trim().toLowerCase().replace(/\s+/gu, " ");
  return lowered.replace(/^(?:the|a|an)\s+/u, "");
}

function containsWholeWordPhrase(longer: string, shorter: string): boolean {
  if (shorter.length === 0) return false;
  const source = escapePatternText(shorter).replace(/ /gu, "\\s+");
  const boundaryBefore = "(?<![\\p{L}\\p{N}_'’])";
  const boundaryAfter = "(?![\\p{L}\\p{N}_'’])";
  const pattern = new RegExp(`${boundaryBefore}${source}${boundaryAfter}`, "u");
  return pattern.test(longer);
}

function castNameWords(name: string): Set<string> {
  const words = new Set<string>();
  for (const word of name.toLowerCase().split(/[^\p{L}\p{N}']+/u)) {
    if (countNameLetters(word) >= 3) words.add(word);
  }
  return words;
}

// Strict name match: after lowercasing and dropping a leading article, the
// names are equal, or the shorter name has 3 or more letters and occurs inside
// the longer name on whole-word boundaries.
export function castNameStrictlyMatches(castName: string, npcName: string): boolean {
  const left = normalizeCastName(castName);
  const right = normalizeCastName(npcName);
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (countNameLetters(shorter) < 3) return false;
  return containsWholeWordPhrase(longer, shorter);
}

function castNamesShareWord(castName: string, npcName: string): boolean {
  const npcWords = castNameWords(npcName);
  for (const word of castNameWords(castName)) {
    if (npcWords.has(word)) return true;
  }
  return false;
}

// Parse-time guard: strict name match plus any shared whole word of 3 or more
// letters.
export function castNameMatchesNpc(castName: string, npcName: string | undefined): boolean {
  if (typeof npcName !== "string") return false;
  if (castNameStrictlyMatches(castName, npcName)) return true;
  return castNamesShareWord(castName, npcName);
}

// A thread contact names an NPC when it is that NPC's id or contains the
// lowercased name. Shared by the Narrator and Plan knows sections.
export function contactMatchesNpc(contact: string, npc: CastNpcRef): boolean {
  const normalized = contact.trim().toLowerCase();
  if (normalized.length === 0) return false;
  if (normalized === npc.id.toLowerCase()) return true;
  const name = typeof npc.name === "string" ? npc.name.trim().toLowerCase() : "";
  return name.length > 0 && normalized.includes(name);
}

// Read-time cast resolution, one entry per cast item. A stored npcId wins.
// Without one, resolve the single NPC whose name matches strictly. Two or more
// matches resolve none.
export function castNpcIdsForThread(
  thread: Pick<PlanThread, "cast">,
  npcs: readonly CastNpcRef[],
): (string | null)[] {
  return (thread.cast ?? []).map((entry) => {
    if (entry.npcId !== undefined) return entry.npcId;
    const matches = npcs.filter(
      (npc) => typeof npc.name === "string" && castNameStrictlyMatches(entry.name, npc.name),
    );
    return matches.length === 1 ? (matches[0]?.id ?? null) : null;
  });
}
