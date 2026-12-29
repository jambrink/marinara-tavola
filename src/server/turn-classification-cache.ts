import type { ValidationIssue } from "../core/issues.ts";

export type UnsupportedDocumentReason = "older" | "newer" | "invalid";

// Classification-only reads deliberately omit the validated Turn body. This
// keeps immutable document data out of the process-local cache and prevents a
// caller from mutating a body shared with another caller.
export type TurnClassificationRead =
  | { ok: true }
  | { ok: false; reason: "not_found" }
  | {
      ok: false;
      reason: UnsupportedDocumentReason;
      schemaVersion: number | null;
      errors: ValidationIssue[];
    };

export const TURN_CLASSIFICATION_CACHE_MAX = 512;

interface TurnClassificationCacheEntry {
  turnId: string;
  revision: number;
  result: TurnClassificationRead;
}

function copyClassification(result: TurnClassificationRead): TurnClassificationRead {
  if (result.ok) return { ok: true };
  if (result.reason === "not_found") return { ok: false, reason: "not_found" };
  return {
    ok: false,
    reason: result.reason,
    schemaVersion: result.schemaVersion,
    errors: result.errors.map((error) => ({ ...error })),
  };
}

// A small process-local LRU. The key includes the host document revision, so
// a rewritten record never reuses the previous revision's classification.
// Map insertion order is refreshed on both reads and writes; the oldest entry
// is evicted when the bound is exceeded.
export class TurnClassificationCache {
  private readonly entries = new Map<string, TurnClassificationCacheEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = TURN_CLASSIFICATION_CACHE_MAX) {
    this.maxEntries = Number.isFinite(maxEntries)
      ? Math.max(1, Math.floor(maxEntries))
      : TURN_CLASSIFICATION_CACHE_MAX;
  }

  private key(turnId: string, revision: number): string {
    return `${turnId}\u0000${revision}`;
  }

  get(turnId: string, revision: number): TurnClassificationRead | null {
    const key = this.key(turnId, revision);
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return copyClassification(entry.result);
  }

  set(turnId: string, revision: number, result: TurnClassificationRead): void {
    const key = this.key(turnId, revision);
    this.entries.delete(key);
    this.entries.set(key, { turnId, revision, result: copyClassification(result) });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  has(turnId: string, revision: number): boolean {
    return this.entries.has(this.key(turnId, revision));
  }

  invalidate(turnId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.turnId === turnId) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
