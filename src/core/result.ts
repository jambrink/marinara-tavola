export type JsonExtraction =
  { ok: true; value: unknown } | { ok: false; code: "empty" | "not_json" | "not_object" };

const FENCED_JSON = /^```json[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/iu;

export function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = FENCED_JSON.exec(trimmed);
  if (!match) return trimmed;
  return (match[1] ?? "").trim();
}

export function extractJsonObject(raw: string | null | undefined): JsonExtraction {
  if (typeof raw !== "string" || raw.trim().length === 0) return { ok: false, code: "empty" };
  const text = stripJsonFence(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Tolerate exactly one extra trailing closer. A model can emit one more
    // `}` than the object needs. Remove only that final character and retry
    // once. Every other malformed shape still fails here.
    if (!text.endsWith("}")) return { ok: false, code: "not_json" };
    try {
      parsed = JSON.parse(text.slice(0, -1).trimEnd());
    } catch {
      return { ok: false, code: "not_json" };
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, code: "not_object" };
  }
  return { ok: true, value: parsed };
}

const CAPACITY_FINISH_REASONS = new Set(["length", "max_tokens", "max_output_tokens"]);

export function isCapacityFinishReason(finishReason: string | null | undefined): boolean {
  if (typeof finishReason !== "string") return false;
  return CAPACITY_FINISH_REASONS.has(finishReason.trim().toLowerCase());
}

// Finish reasons that the Engine provider normalizers pass through for a provider refusal or safety stop.
const PROVIDER_DECLINE_FINISH_REASONS = new Set([
  "content_filter",
  "refusal",
  "refused",
  "safety",
  "recitation",
  "blocklist",
  "prohibited_content",
  "spii",
  "image_safety",
  "blocked",
  "policy_violation",
  "model_armor",
]);

export function isProviderDeclineFinishReason(finishReason: string | null | undefined): boolean {
  if (typeof finishReason !== "string") return false;
  return PROVIDER_DECLINE_FINISH_REASONS.has(finishReason.trim().toLowerCase());
}

export type CompletionClassification =
  | { kind: "ok"; value: unknown }
  | { kind: "capacity" }
  | { kind: "provider_decline" }
  | { kind: "format"; code: "empty" | "not_json" | "not_object" };

export function classifyCompletion(
  content: string | null | undefined,
  finishReason: string,
): CompletionClassification {
  if (isCapacityFinishReason(finishReason)) return { kind: "capacity" };
  if (isProviderDeclineFinishReason(finishReason)) return { kind: "provider_decline" };
  const extracted = extractJsonObject(content);
  if (!extracted.ok) return { kind: "format", code: extracted.code };
  return { kind: "ok", value: extracted.value };
}
