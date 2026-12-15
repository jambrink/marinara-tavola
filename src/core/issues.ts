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

export function unknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issues.push(issue(path ? `${path}.${key}` : key, "unknown_key", "This key is not accepted."));
    }
  }
  return issues;
}
