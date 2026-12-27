export type JsonExtraction =
  { ok: true; value: unknown } | { ok: false; code: "empty" | "not_json" | "not_object"; detail?: string };

const FENCED_JSON = /^```json[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/iu;
const MISSING_BOOLEAN_KEY_QUOTE = /(?<!\\)"(usedComplication|newScene|knownToPlayer)[ \t]*:/gu;
const PARSER_DETAIL_MAX = 200;

export function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = FENCED_JSON.exec(trimmed);
  if (!match) return trimmed;
  return (match[1] ?? "").trim();
}

function parserDetailOf(error: unknown): string | undefined {
  if (!(error instanceof SyntaxError) || typeof error.message !== "string") return undefined;
  const clean = error.message.replace(/\s+/gu, " ").trim();
  return clean.length > 0 ? clean.slice(0, PARSER_DETAIL_MAX) : undefined;
}

export function extractJsonObject(raw: string | null | undefined): JsonExtraction {
  if (typeof raw !== "string" || raw.trim().length === 0) return { ok: false, code: "empty" };
  const text = stripJsonFence(raw);
  const asObject = (parsed: unknown): JsonExtraction =>
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? { ok: true, value: parsed }
      : { ok: false, code: "not_object" };
  try {
    return asObject(JSON.parse(text));
  } catch (firstError) {
    // Narrow, independent retries on the original text only, never combined:
    // 1. Insert the missing closing quote on a known boolean key before `:`.
    // 2. Tolerate exactly one extra trailing `}` closer.
    const candidates: string[] = [];
    const quoted = text.replace(MISSING_BOOLEAN_KEY_QUOTE, '"$1":');
    if (quoted !== text) candidates.push(quoted);
    if (text.endsWith("}")) candidates.push(text.slice(0, -1).trimEnd());
    for (const candidate of candidates) {
      try {
        const result = asObject(JSON.parse(candidate));
        if (result.ok) return result;
      } catch {
        // Try the next candidate, then report the original parser error.
      }
    }
    const detail = parserDetailOf(firstError);
    return { ok: false, code: "not_json", ...(detail !== undefined ? { detail } : {}) };
  }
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
