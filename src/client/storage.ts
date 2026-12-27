import { isValidCampaignId } from "../core/campaign.ts";
import {
  LOOK_PREFS_STORAGE_KEY,
  parseLookPreferences,
  runtimePackageVersion,
  serializeLookPreferences,
  type LookPreferences,
} from "./preferences.ts";
import {
  HINTS_STORAGE_KEY,
  mergeHintBrowserStates,
  parseHintBrowserState,
  serializeHintBrowserState,
  type HintBrowserState,
} from "./hints.ts";
import { THEME_STORAGE_KEY } from "./reader/tone.ts";
import {
  INSTANT_REVEAL_STORAGE_KEY,
  draftsStorageKey,
  draftMapGet,
  draftMapPut,
  draftMapRemove,
  lineKeyForLineId,
  mergeReadLineMarks,
  parseRevealedInstantTurnIds,
  parseStoredDraftMap,
  parseStoredReadState,
  parseVisitState,
  readStateStorageKey,
  readStateWithLineMark,
  serializeStoredDraftMap,
  serializeStoredReadState,
  serializeVisitState,
  visitStorageKey,
  type ComposerDraftState,
  type ReadChainTurn,
  type ReadLineMark,
  type StoredDraftMap,
  type StoredReadState,
  type VisitState,
} from "./pure.ts";

export function readSessionValue(key: string): string | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSessionValue(key: string, value: string | null): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Storage can be blocked or full. The proof UI keeps its in-memory state.
  }
}

export function readLocalValue(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocalValue(key: string, value: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked or full. The UI keeps its in-memory state.
  }
}

// Mirrored local state seam. Successful reads and writes go through
// localStorage, so browser restart and reload keep state. When localStorage is
// blocked or full, a bounded per-tab mirror keeps the session's latest value
// (and never serves a stale localStorage value after a failed write/delete).
const MIRROR_MAX_KEYS = 256;
const MIRROR_MAX_VALUE_CHARS = 524_288;
const mirrorValues = new Map<string, string>();
const dirtyLocalKeys = new Set<string>();

function mirrorSet(key: string, value: string): void {
  if (mirrorValues.has(key)) mirrorValues.delete(key);
  mirrorValues.set(key, value);
  while (mirrorValues.size > MIRROR_MAX_KEYS) {
    const oldest = mirrorValues.keys().next().value;
    if (oldest === undefined) break;
    mirrorValues.delete(oldest);
    dirtyLocalKeys.delete(oldest);
  }
}

function markDirty(key: string): void {
  if (dirtyLocalKeys.has(key)) dirtyLocalKeys.delete(key);
  dirtyLocalKeys.add(key);
  while (dirtyLocalKeys.size > MIRROR_MAX_KEYS) {
    const oldest = dirtyLocalKeys.values().next().value;
    if (oldest === undefined) break;
    dirtyLocalKeys.delete(oldest);
  }
}

export function readMirroredLocalValue(key: string): string | null {
  if (dirtyLocalKeys.has(key)) return mirrorValues.get(key) ?? null;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        if (raw.length <= MIRROR_MAX_VALUE_CHARS) mirrorSet(key, raw);
        return raw;
      }
      mirrorValues.delete(key);
      return null;
    }
  } catch {
    // Fall through to the session mirror below.
  }
  return mirrorValues.get(key) ?? null;
}

export function writeMirroredLocalValue(key: string, value: string | null): void {
  if (value === null) {
    mirrorValues.delete(key);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(key);
        dirtyLocalKeys.delete(key);
        return;
      }
    } catch {
      // Fall through to dirty mirror marker below.
    }
    markDirty(key);
    return;
  }
  if (value.length > MIRROR_MAX_VALUE_CHARS) return;
  mirrorSet(key, value);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
      dirtyLocalKeys.delete(key);
      return;
    }
  } catch {
    // Fall through to dirty mirror marker below.
  }
  markDirty(key);
}

export function resetLocalStateMirror(): void {
  mirrorValues.clear();
  dirtyLocalKeys.clear();
}

function validCampaignStorageKey(campaignId: string, key: string): boolean {
  return isValidCampaignId(campaignId) && key.length <= 200;
}

export function readStoredReadStateForCampaign(campaignId: string): StoredReadState {
  const key = readStateStorageKey(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return parseStoredReadState(null);
  return parseStoredReadState(readMirroredLocalValue(key));
}

export function readLineReadMark(campaignId: string, activeLineId: string | null): ReadLineMark | null {
  const state = readStoredReadStateForCampaign(campaignId);
  return state.lines[lineKeyForLineId(activeLineId)] ?? null;
}

// Monotonic cross-writer write: always re-read the latest stored mark for this
// line from storage first and merge with the incoming mark so a stale tab never
// replaces a newer frontier or drops read IDs written by another writer.
// Returns the merged mark actually persisted.
export function writeLineReadMark(
  campaignId: string,
  activeLineId: string | null,
  mark: ReadLineMark | null,
  chainTurns?: readonly ReadChainTurn[],
  now = Date.now(),
): ReadLineMark | null {
  const key = readStateStorageKey(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return mark;
  const prevRaw = readMirroredLocalValue(key);
  const prevState = parseStoredReadState(prevRaw);
  const lineKey = lineKeyForLineId(activeLineId);
  const storedLineMark = prevState.lines[lineKey] ?? null;
  let nextMark = mark;
  if (mark !== null && storedLineMark !== null) {
    if (chainTurns) {
      nextMark = mergeReadLineMarks(chainTurns, storedLineMark, mark, now);
    } else {
      const newer = storedLineMark.updatedAt > mark.updatedAt ? storedLineMark : mark;
      nextMark = {
        ...newer,
        ids: [...storedLineMark.ids, ...mark.ids.filter((id) => !storedLineMark.ids.includes(id))].slice(-48),
        chainIds: newer.chainIds ?? [],
        updatedAt: Math.max(storedLineMark.updatedAt, mark.updatedAt),
      };
    }
  }
  const nextState = readStateWithLineMark(prevState, activeLineId, nextMark);
  const nextRaw = serializeStoredReadState(nextState);
  const persistedMark = parseStoredReadState(nextRaw).lines[lineKey] ?? nextMark;
  if (nextRaw !== prevRaw) writeMirroredLocalValue(key, nextRaw);
  return persistedMark;
}

function readDraftMapForCampaign(campaignId: string): {
  key: string;
  raw: string | null;
  map: StoredDraftMap;
} {
  const key = draftsStorageKey(campaignId);
  const raw = validCampaignStorageKey(campaignId, key) ? readMirroredLocalValue(key) : null;
  return { key, raw, map: parseStoredDraftMap(raw) };
}

export function readComposerDraftForSlot(
  campaignId: string,
  activeLineId: string | null,
  headTurnId: string | null,
): ComposerDraftState | null {
  if (!isValidCampaignId(campaignId) || headTurnId === null) return null;
  return draftMapGet(readDraftMapForCampaign(campaignId).map, activeLineId, headTurnId);
}

export function saveComposerDraftForSlot(
  campaignId: string,
  activeLineId: string | null,
  headTurnId: string | null,
  draft: ComposerDraftState,
  now = Date.now(),
): void {
  if (headTurnId === null) return;
  const { key, raw, map } = readDraftMapForCampaign(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return;
  const nextRaw = serializeStoredDraftMap(
    draftMapPut(map, { activeLineId, headTurnId, draft, updatedAt: now }),
  );
  if (nextRaw === raw) return;
  writeMirroredLocalValue(key, nextRaw);
}

export function clearComposerDraftForSlot(
  campaignId: string,
  activeLineId: string | null,
  headTurnId: string | null,
): void {
  if (headTurnId === null) return;
  const { key, raw, map } = readDraftMapForCampaign(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return;
  const nextMap = draftMapRemove(map, activeLineId, headTurnId);
  if (nextMap === map && raw === null) return;
  const nextRaw = serializeStoredDraftMap(nextMap);
  if (nextRaw === raw) return;
  writeMirroredLocalValue(key, nextMap.entries.length === 0 ? null : nextRaw);
}

export function readVisitStateForCampaign(campaignId: string): VisitState {
  const key = visitStorageKey(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return parseVisitState(null);
  return parseVisitState(readMirroredLocalValue(key));
}

export function writeVisitStateForCampaign(campaignId: string, state: VisitState): void {
  const key = visitStorageKey(campaignId);
  if (!validCampaignStorageKey(campaignId, key)) return;
  const raw = serializeVisitState(state);
  if (raw === readMirroredLocalValue(key)) return;
  writeMirroredLocalValue(key, raw);
}

const SESSION_TOKEN_KEY = "tavola:session-token:v1";
let fallbackSessionToken: string | null = null;

function newSessionToken(): string {
  try {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  } catch {
    // Fall through to a non-cryptographic bounded token below.
  }
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`.slice(0, 96);
}

// Stable for one browser tab session (survives page reload, cleared by browser
// restart or session storage clear). Falls back to one per-load token when
// sessionStorage is blocked.
export function getSessionToken(): string {
  try {
    if (typeof sessionStorage !== "undefined") {
      const existing = sessionStorage.getItem(SESSION_TOKEN_KEY);
      if (existing && existing.length <= 128) return existing;
      const created = newSessionToken();
      sessionStorage.setItem(SESSION_TOKEN_KEY, created);
      return created;
    }
  } catch {
    // Fall through to module-lifetime token below.
  }
  if (fallbackSessionToken === null) fallbackSessionToken = newSessionToken();
  return fallbackSessionToken;
}

// CP3 per-Turn instant reveal persistence through the same local state seam.
// Format and key stay unchanged: a JSON array of revealed Turn IDs, written only
// on Roll reveal, never before.
export function readInstantReveals(): string[] {
  return parseRevealedInstantTurnIds(readMirroredLocalValue(INSTANT_REVEAL_STORAGE_KEY));
}

export function writeInstantReveals(ids: readonly string[]): void {
  const clean = parseRevealedInstantTurnIds(JSON.stringify(ids));
  writeMirroredLocalValue(INSTANT_REVEAL_STORAGE_KEY, JSON.stringify(clean));
}

// CP6 device-local Look preferences over the mirrored local seam. Corrupt JSON
// or throwing localStorage falls back to whitelist defaults (and CP3's theme
// key) and keeps a per-tab in-memory mirror when writes fail. The theme value is
// also written to CP3's THEME_STORAGE_KEY so the two keys stay in sync.
export function readLookPreferences(packageVersion: string = runtimePackageVersion()): LookPreferences {
  return parseLookPreferences(
    readMirroredLocalValue(LOOK_PREFS_STORAGE_KEY),
    readMirroredLocalValue(THEME_STORAGE_KEY),
    packageVersion,
  );
}

export function writeLookPreferences(
  prefs: LookPreferences,
  packageVersion: string = runtimePackageVersion(),
): LookPreferences {
  const nextRaw = serializeLookPreferences(prefs, packageVersion);
  const normalized = parseLookPreferences(nextRaw, null, packageVersion);
  writeMirroredLocalValue(LOOK_PREFS_STORAGE_KEY, nextRaw);
  writeMirroredLocalValue(THEME_STORAGE_KEY, normalized.theme);
  return normalized;
}

export function patchLookPreferences(
  patch: Partial<LookPreferences>,
  packageVersion: string = runtimePackageVersion(),
): LookPreferences {
  const current = readLookPreferences(packageVersion);
  return writeLookPreferences({ ...current, ...patch }, packageVersion);
}

// CP6 first-time hint state: only { retiredIds, turnId, hintId } is stored.
export function readHintBrowserState(): HintBrowserState {
  return parseHintBrowserState(readMirroredLocalValue(HINTS_STORAGE_KEY));
}

// Monotonic write: always re-read the latest stored hint state and union
// retiredIds before writing (claim and retirement writes alike). Returns the
// merged state actually persisted so callers can sync React state/ref.
export function writeHintBrowserState(state: HintBrowserState): HintBrowserState {
  const raw = readMirroredLocalValue(HINTS_STORAGE_KEY);
  const stored = parseHintBrowserState(raw);
  const merged = mergeHintBrowserStates(stored, state);
  const nextRaw = serializeHintBrowserState(merged);
  if (nextRaw !== raw) writeMirroredLocalValue(HINTS_STORAGE_KEY, nextRaw);
  return merged;
}
