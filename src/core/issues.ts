import type { RefShape } from "./ref-shape.ts";
import type { SemanticItemKind, SemanticViolationEffect } from "./semantic-effects.ts";

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
  refShape?: RefShape;
  effect?: SemanticViolationEffect;
  itemKind?: SemanticItemKind | null;
}

export function issue(path: string, code: string, message: string, refShape?: RefShape): ValidationIssue {
  return refShape ? { path, code, message, refShape } : { path, code, message };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isBoundedString(value: unknown, maxLength: number, minLength = 0): value is string {
  return typeof value === "string" && value.length >= minLength && value.length <= maxLength;
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

export function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export interface ValidationOptions {
  // A finite limit enables bounded validation: later loops stop once the issue
  // cap is reached and oversized collections are not scanned in full.
  errorLimit?: number;
}

export function errorLimitOf(options?: ValidationOptions): number {
  const limit = options?.errorLimit;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.floor(limit);
}

export function isBoundedValidation(options?: ValidationOptions): boolean {
  return Number.isFinite(errorLimitOf(options));
}

// Append nested issues without ever spreading an unbounded list into push.
export function pushValidationIssues(
  target: ValidationIssue[],
  entries: readonly ValidationIssue[],
  limit = Number.POSITIVE_INFINITY,
): void {
  for (const entry of entries) {
    if (target.length >= limit) return;
    target.push(entry);
  }
}

export function unknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  limit = Number.POSITIVE_INFINITY,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  // for...in lets a finite limit stop enumeration early instead of
  // materializing every own key up front. Own-key filtering keeps the same
  // key set as Object.keys for ordinary documents.
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (issues.length >= limit) break;
    if (!allowed.includes(key)) {
      issues.push(issue(path ? `${path}.${key}` : key, "unknown_key", "This key is not accepted."));
    }
  }
  return issues;
}
