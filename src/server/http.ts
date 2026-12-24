import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isPlainObject, type ValidationIssue } from "../core/issues.ts";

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

// Failed body validation with the given issues, or input.type when none were
// collected.
export function bodyValidationFailure(issues?: ValidationIssue[]): {
  ok: false;
  issues: ValidationIssue[];
} {
  return { ok: false, issues: issues && issues.length > 0 ? issues : [issue("", "input.type")] };
}

// Plain-object guard and unknown-key check shared by route body validators.
export function plainBodyValidator(
  body: unknown,
  allowed: readonly string[],
):
  | { ok: true; body: Record<string, unknown>; issues: ValidationIssue[] }
  | { ok: false; issues: ValidationIssue[] } {
  if (!isPlainObject(body)) return bodyValidationFailure();
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  return { ok: true, body, issues };
}

// Route response for failed body validation. Keeps invalidInput's status,
// error code, issue projection, and 20-issue cap.
export function invalidBodyResult(issues?: ValidationIssue[]): RouteResult {
  return invalidInput(bodyValidationFailure(issues).issues);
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
