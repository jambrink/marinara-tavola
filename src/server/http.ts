import type { ValidationIssue } from "../core/issues.ts";

export interface RouteResult {
  status: number;
  body: unknown;
}

export function issue(path: string, code: string): ValidationIssue {
  return { path, code, message: "" };
}

export function invalidInput(issues: ValidationIssue[]): RouteResult {
  return {
    status: 400,
    body: {
      error: "invalid_input",
      issues: issues.slice(0, 20).map((entry) => ({ path: entry.path, code: entry.code })),
    },
  };
}

export function bodyTooLarge(): RouteResult {
  return {
    status: 413,
    body: { error: "body_too_large", message: "The request body is too large." },
  };
}

export function jsonByteLength(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? Buffer.byteLength(text, "utf8") : 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
