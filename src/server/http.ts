import { ROUTE_ERROR_CODES } from "../core/codes.ts";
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
      error: ROUTE_ERROR_CODES.invalidInput,
      issues: issues.slice(0, 20).map((entry) => ({ path: entry.path, code: entry.code })),
    },
  };
}

export function unsupportedCampaign(reason: "older" | "newer" | "invalid"): RouteResult {
  const message =
    reason === "older"
      ? "This campaign was made with an older Tavola. It is not supported."
      : reason === "newer"
        ? "This campaign was made with a newer Tavola. It is read only."
        : "This campaign's stored data is not valid. It is not supported.";
  return { status: 409, body: { error: ROUTE_ERROR_CODES.unsupported, message } };
}

export function bodyTooLarge(): RouteResult {
  return {
    status: 413,
    body: { error: ROUTE_ERROR_CODES.bodyTooLarge, message: "The request body is too large." },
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
