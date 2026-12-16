// Pure helpers for the model evaluation CLI, rescoring, and Markdown summaries.
// This module has no network or file system access.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEMANTIC_ITEM_KINDS,
  SEMANTIC_VIOLATION_EFFECTS,
  emptyRejectedItemCountByKind,
} from "../../src/core/semantic-effects.ts";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const EVAL_REASONING_EFFORTS = ["none", "low", "medium", "high"];
export const EVAL_REF_SHAPES = [
  "new_ref_in_range",
  "new_ref_out_of_range",
  "fixture_id",
  "id_like_unknown",
  "player_keyword",
  "name_like",
  "empty",
  "other",
];
export const REASONING_UNAVAILABLE_TEXT =
  "not reported through the host facade; outputTokens include reasoning when the provider counts it";
export const DEFAULT_ENGINE_URL = "http://127.0.0.1:7860";
export const DEFAULT_EVAL_COUNT = 20;
export const DEFAULT_EVAL_OUT_DIR = "./reports";
export const DEFAULT_PROBE_TIMEOUT_MS = 300_000;
export const MAX_SEMANTIC_ERROR_CODES = 24;
export const MAX_TOP_SEMANTIC_PATHS = 30;
export const MAX_TEXT_LENGTH = 2000;
export const MAX_LABEL_LENGTH = 500;
export const MAX_TOP_ERROR_CODES = 10;

export const USAGE = [
  "Usage: npm run evaluate:model -- --connection <connection-id> [options]",
  "",
  "Required:",
  "  --connection <id>        Saved Narrator connection ID to evaluate",
  "",
  "Options:",
  "  --count <n>              Number of scripted prompts to run (default 20)",
  "  --engine-url <url>       Engine base URL (env TAVOLA_ENGINE_URL, default http://127.0.0.1:7860)",
  "  --out <dir>              Report directory (env TAVOLA_EVAL_OUT, default ./reports)",
  "  --retain-raw <dir>       Directory for raw first and repair responses",
  "  --campaign <id>          Reuse an existing campaign instead of creating one",
  "  --reasoning-effort <v>   none | low | medium | high (default unset)",
  "  --label <text>           Non-secret note stored in the report header",
  "  --probe-timeout <sec>    Timeout for one probe (default 300)",
  "  --allow-insecure-http    Allow Basic credentials over non-loopback http://",
  "  --help                   Show this text",
  "",
  "Environment for non-loopback Engines:",
  "  TAVOLA_ENGINE_USERNAME   Basic Auth username (never stored or printed)",
  "  TAVOLA_ENGINE_PASSWORD   Basic Auth password (never stored or printed)",
].join("\n");

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}

function finiteNumberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeNumberOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function nonNegativeIntegerOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function optionalBoolean(value) {
  return value === true ? true : value === false ? false : null;
}

function sameStringArray(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function isLoopbackHost(hostname) {
  const normalized = String(hostname ?? "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function normalizeEngineUrl(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new Error("The Engine URL is empty.");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The Engine URL is not valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The Engine URL must use http:// or https://.");
  }
  if (url.username || url.password) {
    throw new Error("The Engine URL must not contain credentials.");
  }
  if (url.search || url.hash) {
    throw new Error("The Engine URL must not contain a query or fragment.");
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new Error("The Engine URL must not contain a path.");
  }
  return url.origin;
}

function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

// A child named like "..raw" is inside its parent. Only the parent entry
// itself ("..") or a ".." path segment is outside. A different drive is
// reported as an absolute relative path on Windows.
export function isPathInsideOrEqual(child, parent) {
  const relative = path.relative(pathKey(parent), pathKey(child));
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

export function isFilesystemRoot(target) {
  const resolved = path.resolve(target);
  return path.parse(resolved).root === resolved;
}

// Simple prefix check for Windows UNC and device paths. Other platforms have no
// such path forms.
export function isUncOrDevicePath(target) {
  if (process.platform !== "win32") return false;
  const value = String(target ?? "");
  return value.startsWith("\\\\") || value.startsWith("//");
}

export const RAW_RESPONSES_MISSING_WARNING =
  "Warning: the installed Tavola package does not return probe raw responses. Raw retention writes no raw text for this run.";

// Older installed packages omit rawResponses from the finished probe view.
// An outcome without any probe view (for example, an early cancel) does not warn.
export function shouldWarnMissingRawResponses(rawRetentionEnabled, outcome) {
  return rawRetentionEnabled === true && outcome?.rawResponsesMissing === true;
}

export function sanitizeRawLabel(value, maxLength = 40) {
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 40;
  const cleaned = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, limit)
    .replace(/-+$/gu, "");
  return cleaned || "probe";
}

export function rawProbeFileNames(index) {
  const safeIndex = Number.isInteger(index) && index >= 0 && index <= 9999 ? index : 0;
  const prefix = `probe-${String(safeIndex).padStart(2, "0")}`;
  return { first: `${prefix}-first.txt`, repair: `${prefix}-repair.txt` };
}

export function parseEvaluateArgs(argv, env = {}, options = {}) {
  const maxCount = Number.isInteger(options.maxCount) ? options.maxCount : DEFAULT_EVAL_COUNT;
  const cwd = options.cwd ?? ".";
  const parsed = {
    help: false,
    connection: null,
    count: DEFAULT_EVAL_COUNT,
    engineUrl: env.TAVOLA_ENGINE_URL?.trim() || DEFAULT_ENGINE_URL,
    outDir: env.TAVOLA_EVAL_OUT?.trim() || DEFAULT_EVAL_OUT_DIR,
    retainRaw: null,
    campaign: null,
    reasoningEffort: null,
    label: null,
    probeTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    allowInsecureHttp: false,
  };
  const raw = { count: undefined, reasoningEffort: undefined, probeTimeout: undefined, retainRaw: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (!arg.startsWith("--")) throw new Error(`Unknown argument: ${arg}`);
    let name = arg.slice(2);
    let value;
    const equals = name.indexOf("=");
    if (equals >= 0) {
      value = name.slice(equals + 1);
      name = name.slice(0, equals);
    }
    if (name === "allow-insecure-http") {
      if (value !== undefined) throw new Error("--allow-insecure-http does not take a value.");
      parsed.allowInsecureHttp = true;
      continue;
    }
    if (
      ![
        "connection",
        "count",
        "engine-url",
        "out",
        "retain-raw",
        "campaign",
        "reasoning-effort",
        "label",
        "probe-timeout",
      ].includes(name)
    ) {
      throw new Error(`Unknown argument: --${name}`);
    }
    if (value === undefined) {
      value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value.`);
      index += 1;
    }
    if (name === "connection") parsed.connection = value;
    else if (name === "count") raw.count = value;
    else if (name === "engine-url") parsed.engineUrl = value;
    else if (name === "out") parsed.outDir = value;
    else if (name === "retain-raw") raw.retainRaw = value;
    else if (name === "campaign") parsed.campaign = value;
    else if (name === "reasoning-effort") raw.reasoningEffort = value;
    else if (name === "label") parsed.label = value;
    else if (name === "probe-timeout") raw.probeTimeout = value;
  }
  if (parsed.help) return parsed;
  if (typeof parsed.connection !== "string" || parsed.connection.trim().length === 0) {
    throw new Error("--connection is required.");
  }
  parsed.connection = parsed.connection.trim();
  if (parsed.connection.length > 200) throw new Error("--connection is too long.");
  if (raw.count !== undefined) {
    if (!/^[0-9]+$/u.test(raw.count)) throw new Error("--count must be a whole number.");
    const count = Number.parseInt(raw.count, 10);
    if (!Number.isInteger(count) || count < 1) throw new Error("--count must be at least 1.");
    if (count > maxCount) throw new Error(`--count can be at most ${maxCount}.`);
    parsed.count = count;
  }
  parsed.engineUrl = normalizeEngineUrl(parsed.engineUrl);
  const parsedEngineUrl = new URL(parsed.engineUrl);
  if (
    parsedEngineUrl.protocol === "http:" &&
    !isLoopbackHost(parsedEngineUrl.hostname) &&
    !parsed.allowInsecureHttp &&
    (env.TAVOLA_ENGINE_USERNAME || env.TAVOLA_ENGINE_PASSWORD)
  ) {
    throw new Error(
      "The CLI will not send Basic credentials to a non-loopback http:// Engine URL. Use https:// or pass --allow-insecure-http.",
    );
  }
  parsed.outDir = typeof parsed.outDir === "string" ? parsed.outDir.trim() : "";
  if (!parsed.outDir) throw new Error("--out must not be empty.");
  if (raw.retainRaw !== undefined) {
    const value = raw.retainRaw.trim();
    if (!value) throw new Error("--retain-raw must not be empty.");
    if (isUncOrDevicePath(value)) {
      throw new Error("--retain-raw must not be a UNC or device path.");
    }
    const resolved = path.resolve(cwd, value);
    if (isUncOrDevicePath(resolved)) {
      throw new Error("--retain-raw must not be a UNC or device path.");
    }
    if (isFilesystemRoot(resolved)) {
      throw new Error("--retain-raw must not be a filesystem root.");
    }
    if (isPathInsideOrEqual(resolved, REPO_ROOT) || isPathInsideOrEqual(REPO_ROOT, resolved)) {
      throw new Error("--retain-raw must be outside the repository directory.");
    }
    const outDir = path.resolve(cwd, parsed.outDir);
    if (isPathInsideOrEqual(resolved, outDir) || isPathInsideOrEqual(outDir, resolved)) {
      throw new Error("--retain-raw must be outside the --out report directory.");
    }
    parsed.retainRaw = resolved;
  }
  if (parsed.campaign !== null) {
    parsed.campaign = parsed.campaign.trim();
    if (!parsed.campaign) throw new Error("--campaign must not be empty.");
    if (parsed.campaign.length > 200) throw new Error("--campaign is too long.");
  }
  if (raw.reasoningEffort !== undefined) {
    if (!EVAL_REASONING_EFFORTS.includes(raw.reasoningEffort)) {
      throw new Error(`--reasoning-effort must be one of: ${EVAL_REASONING_EFFORTS.join(", ")}.`);
    }
    parsed.reasoningEffort = raw.reasoningEffort;
  }
  if (parsed.label !== null) {
    parsed.label = parsed.label.trim();
    if (parsed.label.length > MAX_LABEL_LENGTH) {
      throw new Error(`--label can be at most ${MAX_LABEL_LENGTH} characters.`);
    }
    if (parsed.label.length === 0) parsed.label = null;
  }
  if (raw.probeTimeout !== undefined) {
    if (!/^[0-9]+(?:\.[0-9]+)?$/u.test(raw.probeTimeout)) {
      throw new Error("--probe-timeout must be a positive number of seconds.");
    }
    const seconds = Number.parseFloat(raw.probeTimeout);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error("--probe-timeout must be a positive number of seconds.");
    }
    parsed.probeTimeoutMs = Math.round(seconds * 1000);
  }
  return parsed;
}

function beatKindCounts(beats) {
  const counts = { narration: 0, dialogue: 0, thought: 0, whisper: 0 };
  for (const beat of beats) {
    if (!isRecord(beat)) continue;
    if (typeof beat.kind === "string" && hasOwn(counts, beat.kind)) counts[beat.kind] += 1;
  }
  return counts;
}

function changeOpCounts(list, ops) {
  const counts = { total: 0 };
  for (const op of ops) counts[op] = 0;
  if (!Array.isArray(list)) return counts;
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    counts.total += 1;
    if (typeof entry.op === "string" && hasOwn(counts, entry.op)) counts[entry.op] += 1;
  }
  return counts;
}

// Reads only counters and enum names from a validated probe result. It never
// reads beat text, recap text, choice text, speaker names, or record text.
export function summarizeResultStructure(result) {
  if (!isRecord(result)) return null;
  const beats = Array.isArray(result.beats) ? result.beats : [];
  const kinds = beatKindCounts(beats);
  const changes = isRecord(result.changes) ? result.changes : {};
  return {
    beats: { total: beats.length, ...kinds },
    choices: Array.isArray(result.choices) ? result.choices.length : 0,
    changes: {
      npcs: changeOpCounts(changes.npcs, ["create", "update"]),
      quests: changeOpCounts(changes.quests, ["create", "update"]),
      facts: changeOpCounts(changes.facts, ["add"]),
      pressures: changeOpCounts(changes.pressures, ["create", "update"]),
      scene: isRecord(changes.scene),
    },
    checkPresent: isRecord(result.check),
  };
}

function sanitizeSemanticErrorCodes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const refShape = boundedString(entry.refShape, 40);
    const effect = boundedString(entry.effect, 40);
    const itemKind = boundedString(entry.itemKind, 40);
    out.push({
      path: boundedString(entry.path, 120) ?? "",
      code: boundedString(entry.code, 80) ?? "",
      refShape: refShape && EVAL_REF_SHAPES.includes(refShape) ? refShape : "other",
      effect: effect && SEMANTIC_VIOLATION_EFFECTS.includes(effect) ? effect : "diagnostic_only",
      itemKind: itemKind && SEMANTIC_ITEM_KINDS.includes(itemKind) ? itemKind : null,
    });
    if (out.length >= MAX_SEMANTIC_ERROR_CODES) break;
  }
  return out;
}

function sanitizeRejectedCounts(raw) {
  const counts = emptyRejectedItemCountByKind();
  if (!isRecord(raw)) return counts;
  for (const kind of SEMANTIC_ITEM_KINDS) {
    counts[kind] = nonNegativeNumberOrZero(raw[kind]);
  }
  return counts;
}

function sanitizeMetrics(raw) {
  const metrics = isRecord(raw) ? raw : {};
  const reasoningTokens = finiteNumberOrNull(metrics.reasoningTokens);
  const reasoningTokenSource =
    metrics.reasoningTokenSource === "facade_usage"
      ? "facade_usage"
      : metrics.reasoningTokenSource === "unavailable"
        ? "unavailable"
        : reasoningTokens !== null
          ? "facade_usage"
          : "unavailable";
  return {
    latencyMs: finiteNumberOrNull(metrics.latencyMs),
    finishReason: boundedString(metrics.finishReason, 60),
    promptTokens: finiteNumberOrNull(metrics.promptTokens),
    outputTokens: finiteNumberOrNull(metrics.outputTokens),
    reasoningTokens,
    reasoningTokenSource,
    mode: boundedString(metrics.mode, 20),
    contextLimit: finiteNumberOrNull(metrics.contextLimit),
    outputLimit: finiteNumberOrNull(metrics.outputLimit),
    unknownContextLimit: metrics.unknownContextLimit === true,
    jsonParsedFirstPass: optionalBoolean(metrics.jsonParsedFirstPass),
    schemaValidFirstPass: optionalBoolean(metrics.schemaValidFirstPass),
    strictCompliantFirstPass: optionalBoolean(metrics.strictCompliantFirstPass),
    repairAttempted: metrics.repairAttempted === true,
    repairSucceeded: metrics.repairSucceeded === true,
    finalUsable: metrics.finalUsable === true,
    strictCompliantFinal: metrics.strictCompliantFinal === true,
    semanticViolationCount: nonNegativeNumberOrZero(metrics.semanticViolationCount),
    rejectedItemCount: nonNegativeNumberOrZero(metrics.rejectedItemCount),
    rejectedItemCountByKind: sanitizeRejectedCounts(metrics.rejectedItemCountByKind),
    droppedFieldCount: nonNegativeNumberOrZero(metrics.droppedFieldCount),
    semanticErrorCodes: sanitizeSemanticErrorCodes(metrics.semanticErrorCodes),
    capacityFailure: metrics.capacityFailure === true,
  };
}

export function buildPromptReportEntry(promptMeta, outcome) {
  const status = boundedString(outcome?.status, 40) ?? "failed";
  const metrics = sanitizeMetrics(outcome?.metrics);
  const mode = boundedString(promptMeta?.mode, 20) ?? metrics.mode ?? "opening";
  return {
    promptId: boundedString(promptMeta?.id, 80) ?? "",
    category: boundedString(promptMeta?.category, 60) ?? "",
    mode,
    status,
    errorCode: boundedString(outcome?.errorCode, 80),
    latencyMs: metrics.latencyMs,
    finishReason: metrics.finishReason,
    promptTokens: metrics.promptTokens,
    outputTokens: metrics.outputTokens,
    reasoningTokens: metrics.reasoningTokens,
    reasoningTokenSource: metrics.reasoningTokenSource,
    contextLimit: metrics.contextLimit,
    outputLimit: metrics.outputLimit,
    unknownContextLimit: metrics.unknownContextLimit,
    jsonParsedFirstPass: metrics.jsonParsedFirstPass,
    schemaValidFirstPass: metrics.schemaValidFirstPass,
    strictCompliantFirstPass: metrics.strictCompliantFirstPass,
    repairAttempted: metrics.repairAttempted,
    repairSucceeded: metrics.repairSucceeded,
    finalUsable: metrics.finalUsable,
    strictCompliantFinal: metrics.strictCompliantFinal,
    semanticViolationCount: metrics.semanticViolationCount,
    rejectedItemCount: metrics.rejectedItemCount,
    rejectedItemCountByKind: metrics.rejectedItemCountByKind,
    droppedFieldCount: metrics.droppedFieldCount,
    semanticErrorCodes: metrics.semanticErrorCodes,
    capacityFailure: metrics.capacityFailure,
    structure: summarizeResultStructure(outcome?.result),
  };
}

export function numericStats(values) {
  const clean = values
    .filter((value) => typeof value === "number" && Number.isFinite(value))
    .sort((left, right) => left - right);
  if (clean.length === 0) {
    return { count: 0, sum: null, min: null, median: null, p90: null, max: null };
  }
  const sum = clean.reduce((total, value) => total + value, 0);
  const middle = Math.floor(clean.length / 2);
  const median = clean.length % 2 === 1 ? clean[middle] : (clean[middle - 1] + clean[middle]) / 2;
  const p90Index = Math.min(clean.length - 1, Math.ceil(clean.length * 0.9) - 1);
  return {
    count: clean.length,
    sum,
    min: clean[0],
    median,
    p90: clean[p90Index],
    max: clean[clean.length - 1],
  };
}

function latencyStats(entries) {
  const stats = numericStats(entries.map((entry) => entry.latencyMs));
  return {
    count: stats.count,
    min: stats.min,
    median: stats.median,
    p90: stats.p90,
    max: stats.max,
  };
}

function tokenStats(entries, key) {
  const values = entries.map((entry) => entry[key]).filter((value) => value !== null);
  const stats = numericStats(values);
  return {
    reported: stats.count,
    sum: stats.sum,
    min: stats.min,
    median: stats.median,
    p90: stats.p90,
    max: stats.max,
  };
}

export function normalizeSemanticPath(value) {
  return String(value ?? "").replace(/\[\d+\]/gu, "[]");
}

function summarizeBooleanMetric(entries, key) {
  let yes = 0;
  let no = 0;
  let unavailable = 0;
  for (const entry of entries) {
    if (entry[key] === true) yes += 1;
    else if (entry[key] === false) no += 1;
    else unavailable += 1;
  }
  const known = yes + no;
  return { yes, no, unavailable, rate: known > 0 ? yes / known : null };
}

function issueGroupKey(issue) {
  const path = normalizeSemanticPath(issue.path);
  const refShape = issue.refShape ?? "other";
  const effect = issue.effect ?? "diagnostic_only";
  const itemKind = issue.itemKind ?? "";
  return `${path}\u0000${refShape}\u0000${effect}\u0000${itemKind}`;
}

export function aggregateEntries(entries) {
  const statusCounts = { succeeded: 0, failed: 0, cancelled: 0, timeout: 0 };
  let repairSuccesses = 0;
  let responsesWithSemanticViolations = 0;
  let semanticViolationTotal = 0;
  let rejectedItemCount = 0;
  let droppedFieldCount = 0;
  const rejectedItemCountByKind = emptyRejectedItemCountByKind();
  const codeCounts = new Map();
  const pathShapeEffectCounts = new Map();
  const reasoningTokenSourceCounts = { facade_usage: 0, unavailable: 0 };
  for (const entry of entries) {
    if (hasOwn(statusCounts, entry.status)) statusCounts[entry.status] += 1;
    if (entry.repairAttempted && entry.repairSucceeded) repairSuccesses += 1;
    if (entry.semanticViolationCount > 0) responsesWithSemanticViolations += 1;
    semanticViolationTotal += entry.semanticViolationCount;
    if (typeof entry.rejectedItemCount === "number") rejectedItemCount += entry.rejectedItemCount;
    if (typeof entry.droppedFieldCount === "number") droppedFieldCount += entry.droppedFieldCount;
    if (isRecord(entry.rejectedItemCountByKind)) {
      for (const kind of SEMANTIC_ITEM_KINDS) {
        rejectedItemCountByKind[kind] += nonNegativeNumberOrZero(entry.rejectedItemCountByKind[kind]);
      }
    }
    if (entry.reasoningTokenSource === "facade_usage") reasoningTokenSourceCounts.facade_usage += 1;
    else reasoningTokenSourceCounts.unavailable += 1;
    for (const issue of entry.semanticErrorCodes) {
      if (issue.code) codeCounts.set(issue.code, (codeCounts.get(issue.code) ?? 0) + 1);
      const key = issueGroupKey(issue);
      pathShapeEffectCounts.set(key, (pathShapeEffectCounts.get(key) ?? 0) + 1);
    }
  }
  const topSemanticErrorCodes = [...codeCounts.entries()]
    .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .slice(0, MAX_TOP_ERROR_CODES)
    .map(([code, count]) => ({ code, count }));
  const semanticByPathAndRefShape = [...pathShapeEffectCounts.entries()]
    .map(([key, count]) => {
      const [path, refShape, effect, itemKind] = key.split("\u0000");
      return { path, refShape, effect, itemKind: itemKind || null, count };
    })
    .sort(
      (left, right) =>
        right.count - left.count ||
        (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) ||
        (left.refShape < right.refShape ? -1 : left.refShape > right.refShape ? 1 : 0) ||
        (left.effect < right.effect ? -1 : left.effect > right.effect ? 1 : 0) ||
        String(left.itemKind ?? "").localeCompare(String(right.itemKind ?? "")),
    )
    .slice(0, MAX_TOP_SEMANTIC_PATHS);
  const total = entries.length;
  return {
    count: total,
    statusCounts,
    booleanMetrics: {
      jsonParsedFirstPass: summarizeBooleanMetric(entries, "jsonParsedFirstPass"),
      schemaValidFirstPass: summarizeBooleanMetric(entries, "schemaValidFirstPass"),
      strictCompliantFirstPass: summarizeBooleanMetric(entries, "strictCompliantFirstPass"),
      finalUsable: summarizeBooleanMetric(entries, "finalUsable"),
      strictCompliantFinal: summarizeBooleanMetric(entries, "strictCompliantFinal"),
    },
    repairAttempts: entries.filter((entry) => entry.repairAttempted).length,
    repairSuccesses,
    responsesWithSemanticViolations,
    semanticViolationTotal,
    rejectedItemCount,
    rejectedItemCountByKind,
    droppedFieldCount,
    topSemanticErrorCodes,
    semanticByPathAndRefShape,
    capacityFailures: entries.filter((entry) => entry.capacityFailure || entry.errorCode === "capacity")
      .length,
    formatFailures: entries.filter((entry) => entry.errorCode === "format_invalid").length,
    providerErrors: entries.filter(
      (entry) => entry.errorCode === "provider_error" || entry.errorCode === "provider_declined",
    ).length,
    timeouts: entries.filter((entry) => entry.status === "timeout" || entry.errorCode === "timeout").length,
    latencyMs: latencyStats(entries),
    reasoningTokenSourceCounts,
    tokenStats: {
      promptTokens: tokenStats(entries, "promptTokens"),
      outputTokens: tokenStats(entries, "outputTokens"),
      reasoningTokens: tokenStats(entries, "reasoningTokens"),
    },
  };
}

export function unavailableReasoningSummary() {
  return REASONING_UNAVAILABLE_TEXT;
}

// v0/v1 previous summaries used old field names and wording. Keep the raw
// numbers only in the previous contract section.
function previousStat(raw, keys) {
  const source = isRecord(raw) ? raw : {};
  const out = {};
  for (const key of keys) out[key] = finiteNumberOrNull(source[key]);
  return out;
}

function sanitizePreviousSummary(raw) {
  if (!isRecord(raw)) return null;
  const statusCounts = isRecord(raw.statusCounts) ? raw.statusCounts : {};
  const topCodes = Array.isArray(raw.topSemanticErrorCodes) ? raw.topSemanticErrorCodes : [];
  const tokenStats = isRecord(raw.tokenStats) ? raw.tokenStats : {};
  const tokenKeys = ["reported", "sum", "min", "median", "p90", "max"];
  return {
    count: nonNegativeNumberOrZero(raw.count),
    statusCounts: {
      succeeded: nonNegativeNumberOrZero(statusCounts.succeeded),
      failed: nonNegativeNumberOrZero(statusCounts.failed),
      cancelled: nonNegativeNumberOrZero(statusCounts.cancelled),
      timeout: nonNegativeNumberOrZero(statusCounts.timeout),
    },
    firstPassCompliant: nonNegativeNumberOrZero(raw.firstPassCompliant),
    firstPassComplianceRate: finiteNumberOrNull(raw.firstPassComplianceRate),
    repairAttempts: nonNegativeNumberOrZero(raw.repairAttempts),
    repairSuccesses: nonNegativeNumberOrZero(raw.repairSuccesses),
    semanticFailureProbes: nonNegativeNumberOrZero(raw.semanticFailureProbes),
    semanticErrorTotal: nonNegativeNumberOrZero(raw.semanticErrorTotal),
    topSemanticErrorCodes: topCodes
      .filter((entry) => isRecord(entry))
      .slice(0, MAX_TOP_ERROR_CODES)
      .map((entry) => ({
        code: boundedString(entry.code, 80) ?? "",
        count: nonNegativeNumberOrZero(entry.count),
      })),
    capacityFailures: nonNegativeNumberOrZero(raw.capacityFailures),
    formatFailures: nonNegativeNumberOrZero(raw.formatFailures),
    providerErrors: nonNegativeNumberOrZero(raw.providerErrors),
    timeouts: nonNegativeNumberOrZero(raw.timeouts),
    latencyMs: previousStat(raw.latencyMs, ["count", "min", "median", "p90", "max"]),
    tokenStats: {
      promptTokens: previousStat(tokenStats.promptTokens, tokenKeys),
      outputTokens: previousStat(tokenStats.outputTokens, tokenKeys),
      reasoningTokens: previousStat(tokenStats.reasoningTokens, tokenKeys),
    },
  };
}

function sanitizePreviousReport(raw) {
  if (!isRecord(raw)) return null;
  const summary = sanitizePreviousSummary(raw.summary);
  if (!summary) return null;
  return {
    generatedAt: boundedString(raw.generatedAt, 40),
    reasoningEffort: boundedString(raw.reasoningEffort, 20),
    summary,
  };
}

function sanitizeRescore(raw) {
  if (!isRecord(raw)) return null;
  const stringList = (value) =>
    Array.isArray(value)
      ? value
          .filter((entry) => typeof entry === "string")
          .slice(0, 20)
          .map((entry) => entry.slice(0, 120))
      : [];
  return {
    source: boundedString(raw.source, 40),
    newModelCalls: Number.isInteger(raw.newModelCalls) ? raw.newModelCalls : null,
    rescoredAt: boundedString(raw.rescoredAt, 40),
    rawReportSha256: boundedString(raw.rawReportSha256, 80),
    derivedFields: stringList(raw.derivedFields),
    unavailableFields: stringList(raw.unavailableFields),
  };
}

export function buildReport(input) {
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const engine = isRecord(input.engine) ? input.engine : {};
  const model = isRecord(input.model) ? input.model : {};
  return {
    schemaVersion: 3,
    kind: "tavola-model-evaluation",
    generatedAt: boundedString(input.generatedAt, 40),
    engine: {
      version: boundedString(engine.version, 80),
      commit: boundedString(engine.commit, 80),
      healthDetailsAvailable: engine.healthDetailsAvailable === true,
    },
    tavola: {
      version: boundedString(input.tavolaVersion, 40),
    },
    campaignId: boundedString(input.campaignId, 200),
    connectionId: boundedString(input.connectionId, 200),
    model: {
      name: boundedString(model.name, 200),
      providerImplementation: boundedString(model.providerImplementation, 120),
    },
    label: boundedString(input.label, MAX_LABEL_LENGTH),
    reasoningEffort: boundedString(input.reasoningEffort, 20),
    ...(input.rawRetentionEnabled === true ? { rawRetentionEnabled: true } : {}),
    requestedCount: Number.isInteger(input.requestedCount) ? input.requestedCount : entries.length,
    count: entries.length,
    rescore: sanitizeRescore(input.rescore),
    previous: sanitizePreviousReport(input.previous),
    summary: aggregateEntries(entries),
    probes: entries,
  };
}

function formatRate(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "n/a";
  return `${(rate * 100).toFixed(1)}%`;
}

function formatStat(stats, key) {
  const value = stats?.[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatBooleanMetric(name, metric) {
  return `- ${name}: ${formatRate(metric?.rate)} of known (${metric?.yes ?? 0} yes, ${metric?.no ?? 0} no, ${metric?.unavailable ?? 0} unavailable)`;
}

function structureSummary(structure) {
  if (!structure) return "-";
  const changes = isRecord(structure.changes) ? structure.changes : {};
  const opPair = (value) => `${value?.create ?? 0}/${value?.update ?? 0}`;
  const parts = [
    `beats ${structure.beats?.total ?? 0}`,
    `choices ${structure.choices ?? 0}`,
    `npcs ${opPair(changes.npcs)}`,
    `quests ${opPair(changes.quests)}`,
    `facts ${changes.facts?.add ?? 0}`,
    `pressures ${opPair(changes.pressures)}`,
    `scene ${changes.scene ? "yes" : "no"}`,
    `check ${structure.checkPresent ? "yes" : "no"}`,
  ];
  return parts.join(", ");
}

function tokenStatsLine(name, stats) {
  if (name === "reasoningTokens" && (!stats || stats.reported === 0)) {
    return `- reasoningTokens: ${REASONING_UNAVAILABLE_TEXT}`;
  }
  return `- ${name}: reported ${stats?.reported ?? 0}, sum ${formatStat(stats, "sum")}, min ${formatStat(stats, "min")}, median ${formatStat(stats, "median")}, p90 ${formatStat(stats, "p90")}, max ${formatStat(stats, "max")}`;
}

function reasoningTokensCell(probe) {
  if (typeof probe.reasoningTokens === "number") return String(probe.reasoningTokens);
  if (probe.reasoningTokenSource === "unavailable") return "unavail.";
  return "unavail.";
}

function booleanCell(value) {
  if (value === null || value === undefined) return "unavail.";
  return value ? "yes" : "no";
}

function rejectedKindsSummary(byKind) {
  return SEMANTIC_ITEM_KINDS.map((kind) => `${kind} ${byKind?.[kind] ?? 0}`).join(", ");
}

export function renderReportMarkdown(report) {
  const lines = [];
  const summary = report.summary ?? {};
  lines.push("# Tavola model evaluation", "");
  lines.push(`Generated: ${report.generatedAt ?? "unknown"}`, "");
  if (report.rescore) {
    lines.push(
      `Rescored from raw-v1 without new model calls (rescored at ${report.rescore.rescoredAt ?? "unknown"}).`,
      "",
    );
    lines.push(`- Raw report SHA-256: \`${report.rescore.rawReportSha256 ?? "unknown"}\``);
    lines.push(`- Derived fields: ${report.rescore.derivedFields?.join(", ") || "(none)"}`);
    lines.push(`- Unavailable fields: ${report.rescore.unavailableFields?.join(", ") || "(none)"}`, "");
  }
  lines.push("## Setup", "");
  lines.push(`- Engine version: ${report.engine?.version ?? "not reported"}`);
  lines.push(`- Engine commit: ${report.engine?.commit ?? "not reported"}`);
  lines.push(`- Engine health details available: ${report.engine?.healthDetailsAvailable ? "yes" : "no"}`);
  lines.push(`- Tavola version: ${report.tavola?.version ?? "unknown"}`);
  lines.push(`- Campaign ID: \`${report.campaignId ?? "unknown"}\``);
  lines.push(`- Connection ID: \`${report.connectionId ?? "unknown"}\``);
  lines.push(`- Model: ${report.model?.name ?? "not reported"}`);
  lines.push(`- Provider implementation: ${report.model?.providerImplementation ?? "not reported"}`);
  lines.push(`- Label: ${report.label ?? "(none)"}`);
  lines.push(`- Reasoning effort: ${report.reasoningEffort ?? "unset"}`);
  if (report.rawRetentionEnabled === true) lines.push("- Raw retention enabled: yes");
  lines.push(`- Probes: ${report.count} of ${report.requestedCount}`, "");
  lines.push("## Aggregate", "");
  lines.push(`- Succeeded: ${summary.statusCounts?.succeeded ?? 0}`);
  lines.push(`- Failed: ${summary.statusCounts?.failed ?? 0}`);
  lines.push(`- Cancelled: ${summary.statusCounts?.cancelled ?? 0}`);
  lines.push(`- Timeouts: ${summary.timeouts ?? 0}`);
  const booleans = summary.booleanMetrics ?? {};
  lines.push(formatBooleanMetric("JSON parsed first pass", booleans.jsonParsedFirstPass));
  lines.push(formatBooleanMetric("Schema valid first pass", booleans.schemaValidFirstPass));
  lines.push(formatBooleanMetric("Strict compliant first pass", booleans.strictCompliantFirstPass));
  lines.push(formatBooleanMetric("Final usable", booleans.finalUsable));
  lines.push(formatBooleanMetric("Strict compliant final", booleans.strictCompliantFinal));
  lines.push(
    `- Repair attempts: ${summary.repairAttempts ?? 0}; repair successes: ${summary.repairSuccesses ?? 0}`,
  );
  lines.push(
    `- Responses with semantic violations: ${summary.responsesWithSemanticViolations ?? 0} of ${summary.count ?? 0}; semantic violations: ${summary.semanticViolationTotal ?? 0}`,
  );
  lines.push(
    `- Rejected items: ${summary.rejectedItemCount ?? 0} (${rejectedKindsSummary(summary.rejectedItemCountByKind)})`,
  );
  lines.push(`- Dropped fields: ${summary.droppedFieldCount ?? 0}`);
  const topCodes = summary.topSemanticErrorCodes ?? [];
  lines.push(
    `- Top semantic violation codes: ${topCodes.length > 0 ? topCodes.map((entry) => `${entry.code} (${entry.count})`).join(", ") : "none"}`,
  );
  lines.push(`- Capacity failures: ${summary.capacityFailures ?? 0}`);
  lines.push(`- Format failures: ${summary.formatFailures ?? 0}`);
  lines.push(`- Provider errors: ${summary.providerErrors ?? 0}`);
  const latency = summary.latencyMs ?? {};
  lines.push(
    `- Latency ms: min ${formatStat(latency, "min")}, median ${formatStat(latency, "median")}, p90 ${formatStat(latency, "p90")}, max ${formatStat(latency, "max")}`,
  );
  lines.push(tokenStatsLine("promptTokens", summary.tokenStats?.promptTokens));
  lines.push(tokenStatsLine("outputTokens", summary.tokenStats?.outputTokens));
  lines.push(tokenStatsLine("reasoningTokens", summary.tokenStats?.reasoningTokens));
  const sourceCounts = summary.reasoningTokenSourceCounts ?? { facade_usage: 0, unavailable: 0 };
  lines.push(
    `- Reasoning token source: facade_usage ${sourceCounts.facade_usage ?? 0}; unavailable ${sourceCounts.unavailable ?? 0}`,
  );
  if ((sourceCounts.unavailable ?? 0) > 0 && (summary.tokenStats?.reasoningTokens?.reported ?? 0) > 0) {
    lines.push(`- reasoningTokens: ${REASONING_UNAVAILABLE_TEXT} (${sourceCounts.unavailable} probes)`);
  }
  lines.push("");
  lines.push("## Metric legend", "");
  lines.push(
    "JSON parsed first pass means the first response parsed as a JSON object. Schema valid first pass means the first response passed structural schema validation (renamed from v1 firstPassCompliant). Strict compliant first pass means the first response parsed, was schema valid, and had zero semantic violations. Final usable means a validated response was returned. Strict compliant final means the returned response had zero semantic violations. Semantic violations carry an effect: item_rejected with an itemKind means that item is absent from the returned response; field_dropped means the field is absent while the containing item remains; response_failed means the response failed; diagnostic_only records an issue without a returned value change. A response with semantic violations is not strict compliant.",
    "",
  );
  lines.push("## Semantic violations by path, refShape, effect, and itemKind", "");
  const semanticRows = summary.semanticByPathAndRefShape ?? [];
  if (semanticRows.length === 0) {
    lines.push("No semantic violations.", "");
  } else {
    lines.push("| Path | refShape | effect | itemKind | Count |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const row of semanticRows) {
      lines.push(
        `| ${row.path} | ${row.refShape} | ${row.effect ?? "-"} | ${row.itemKind ?? "-"} | ${row.count} |`,
      );
    }
    lines.push("");
  }
  const previous = report.previous;
  if (previous && previous.summary) {
    const old = previous.summary;
    lines.push("## Previous contract (v0, empty world)", "");
    lines.push(
      `- Previous report: ${previous.generatedAt ?? "unknown"} (reasoning effort: ${previous.reasoningEffort ?? "unset"})`,
    );
    lines.push(
      `- Status: succeeded ${old.statusCounts.succeeded}, failed ${old.statusCounts.failed}, cancelled ${old.statusCounts.cancelled}, timeouts ${old.timeouts}`,
    );
    lines.push(
      `- v0 firstPassCompliant metric (historical name): ${formatRate(old.firstPassComplianceRate)} (${old.firstPassCompliant}/${old.count}); repairs ${old.repairAttempts}/${old.repairSuccesses}; semantic failures ${old.semanticFailureProbes} probes; ${old.semanticErrorTotal} semantic errors`,
    );
    lines.push(
      `- Top semantic error codes: ${old.topSemanticErrorCodes.length > 0 ? old.topSemanticErrorCodes.map((entry) => `${entry.code} (${entry.count})`).join(", ") : "none"}`,
    );
    lines.push(
      `- Capacity failures: ${old.capacityFailures}; format failures: ${old.formatFailures}; provider errors: ${old.providerErrors}`,
    );
    lines.push(
      `- Latency ms: min ${formatStat(old.latencyMs, "min")}, median ${formatStat(old.latencyMs, "median")}, p90 ${formatStat(old.latencyMs, "p90")}, max ${formatStat(old.latencyMs, "max")}`,
    );
    lines.push(tokenStatsLine("promptTokens", old.tokenStats.promptTokens));
    lines.push(tokenStatsLine("outputTokens", old.tokenStats.outputTokens));
    if (old.tokenStats.reasoningTokens?.reported > 0) {
      lines.push(tokenStatsLine("reasoningTokens", old.tokenStats.reasoningTokens));
    } else {
      lines.push(`- reasoningTokens: ${REASONING_UNAVAILABLE_TEXT}`);
    }
    lines.push("");
  }
  lines.push("## Probes", "");
  lines.push(
    "| ID | Category | Mode | Status | Error | ms | Finish | Tokens P/O/R | JSON | Schema | Strict 1st | Repair | Final usable | Strict final | Sem viol | Rejected | Dropped | Capacity | Structure |",
  );
  lines.push(
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const probe of report.probes ?? []) {
    const tokens = `${probe.promptTokens ?? "-"}/${probe.outputTokens ?? "-"}/${reasoningTokensCell(probe)}`;
    const repair = probe.repairAttempted ? (probe.repairSucceeded ? "yes:ok" : "yes:fail") : "no";
    const sem = `${probe.semanticViolationCount}${
      probe.semanticErrorCodes.length > 0
        ? ` (${probe.semanticErrorCodes.map((entry) => `${entry.code}:${entry.effect}${entry.itemKind ? `:${entry.itemKind}` : ""}`).join(",")})`
        : ""
    }`;
    const rejected = `${probe.rejectedItemCount ?? "unavail."}`;
    const dropped = `${probe.droppedFieldCount ?? "unavail."}`;
    lines.push(
      `| ${probe.promptId} | ${probe.category} | ${probe.mode ?? "-"} | ${probe.status} | ${probe.errorCode ?? "-"} | ${probe.latencyMs ?? "-"} | ${probe.finishReason ?? "-"} | ${tokens} | ${booleanCell(probe.jsonParsedFirstPass)} | ${booleanCell(probe.schemaValidFirstPass)} | ${booleanCell(probe.strictCompliantFirstPass)} | ${repair} | ${booleanCell(probe.finalUsable)} | ${booleanCell(probe.strictCompliantFinal)} | ${sem} | ${rejected} | ${dropped} | ${probe.capacityFailure ? "yes" : "no"} | ${structureSummary(probe.structure)} |`,
    );
  }
  lines.push("");
  lines.push("## Excluded data", "");
  lines.push(
    "- This report omits prompt text, model prose, credentials, Engine base URLs, and request headers.",
  );
  lines.push("");
  return `${lines.join("\n")}`;
}
