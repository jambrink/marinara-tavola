export type CanonicalJsonResult =
  { ok: true; value: string } | { ok: false; reason: "cycle" | "unsupported" | "non_finite" };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serialize(value: unknown, stack: Set<object>): CanonicalJsonResult {
  if (value === null) return { ok: true, value: "null" };
  const kind = typeof value;
  if (kind === "string") return { ok: true, value: JSON.stringify(value) };
  if (kind === "boolean") return { ok: true, value: value ? "true" : "false" };
  if (kind === "number") {
    if (!Number.isFinite(value)) return { ok: false, reason: "non_finite" };
    return { ok: true, value: Object.is(value, -0) ? "0" : JSON.stringify(value) };
  }
  if (kind === "undefined" || kind === "function" || kind === "symbol" || kind === "bigint") {
    return { ok: false, reason: "unsupported" };
  }
  if (kind !== "object") return { ok: false, reason: "unsupported" };
  const object = value as object;
  if (stack.has(object)) return { ok: false, reason: "cycle" };
  stack.add(object);
  try {
    if (Array.isArray(value)) {
      const parts: string[] = [];
      for (const entry of value) {
        const serialized = serialize(entry, stack);
        if (!serialized.ok) return serialized;
        parts.push(serialized.value);
      }
      return { ok: true, value: `[${parts.join(",")}]` };
    }
    if (!isPlainRecord(value)) return { ok: false, reason: "unsupported" };
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const entry = value[key];
      if (entry === undefined) continue;
      const serialized = serialize(entry, stack);
      if (!serialized.ok) return serialized;
      parts.push(`${JSON.stringify(key)}:${serialized.value}`);
    }
    return { ok: true, value: `{${parts.join(",")}}` };
  } finally {
    stack.delete(object);
  }
}

// Stable canonical JSON: object keys are sorted, arrays keep their order, and
// unsupported values fail instead of silently changing the result.
export function tryCanonicalJson(value: unknown): CanonicalJsonResult {
  return serialize(value, new Set());
}

export function canonicalJson(value: unknown): string {
  const result = tryCanonicalJson(value);
  if (!result.ok) throw new Error(`Value cannot be serialized as canonical JSON: ${result.reason}.`);
  return result.value;
}

export function canonicalJsonLength(value: unknown): number | null {
  const result = tryCanonicalJson(value);
  return result.ok ? result.value.length : null;
}

export function withinCanonicalBudget(value: unknown, maxCharacters: number): boolean {
  const length = canonicalJsonLength(value);
  return length !== null && length <= maxCharacters;
}

export function utf16Length(value: string): number {
  return value.length;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function codePointWidth(value: string, index: number): number {
  const code = value.charCodeAt(index);
  if (isHighSurrogate(code) && index + 1 < value.length) {
    const next = value.charCodeAt(index + 1);
    if (isLowSurrogate(next)) return 2;
  }
  return 1;
}

export function codePointLength(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index += codePointWidth(value, index)) {
    count += 1;
  }
  return count;
}

export function codePointsAtMost(value: string, maxCodePoints: number): boolean {
  if (value.length <= maxCodePoints) return true;
  if (!(maxCodePoints >= 0)) return false;
  let count = 0;
  for (let index = 0; index < value.length; index += codePointWidth(value, index)) {
    count += 1;
    if (count > maxCodePoints) return false;
  }
  return true;
}

export function truncateCodePoints(value: string, maxCodePoints: number): string {
  if (value.length <= maxCodePoints) return value;
  if (Number.isNaN(maxCodePoints)) return "";
  const numeric = Math.trunc(maxCodePoints);
  if (numeric === Number.POSITIVE_INFINITY) return value;
  const limit = numeric < 0 ? Math.max(0, codePointLength(value) + numeric) : numeric;
  let count = 0;
  let index = 0;
  while (index < value.length && count < limit) {
    index += codePointWidth(value, index);
    count += 1;
  }
  return value.slice(0, index);
}
