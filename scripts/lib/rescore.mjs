import {
  SEMANTIC_CODE_EFFECTS,
  semanticEffectForIssue,
  summarizeSemanticIssues,
} from "../../src/core/semantic-effects.ts";
import { buildReport } from "./evaluate.mjs";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeIntegerOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function mapSemanticCode(entry) {
  const path = typeof entry?.path === "string" ? entry.path.slice(0, 120) : "";
  const code = typeof entry?.code === "string" ? entry.code.slice(0, 80) : "";
  const refShape = typeof entry?.refShape === "string" ? entry.refShape : "other";
  const effect = semanticEffectForIssue(path, code);
  return {
    path,
    code,
    refShape,
    effect: effect.effect,
    itemKind: effect.itemKind,
  };
}

function rescoreProbe(rawProbe) {
  const noFirstCompletion =
    rawProbe.status === "timeout" ||
    rawProbe.status === "cancelled" ||
    rawProbe.errorCode === "provider_error" ||
    rawProbe.errorCode === "provider_declined";
  const schemaValidFirstPass = noFirstCompletion ? null : rawProbe.firstPassCompliant === true;
  const rawCodes = Array.isArray(rawProbe.semanticErrorCodes) ? rawProbe.semanticErrorCodes : [];
  const mappedIssues = rawCodes.filter(isRecord).map(mapSemanticCode);
  const recordedCount = nonNegativeIntegerOrNull(rawProbe.semanticErrorCount);
  const semanticViolationCount = recordedCount !== null ? recordedCount : mappedIssues.length;
  const complete = mappedIssues.length === semanticViolationCount;
  const unknownCodes = rawCodes
    .filter(isRecord)
    .filter((entry) => typeof entry.code !== "string" || !SEMANTIC_CODE_EFFECTS[entry.code]).length;
  const countsAvailable = complete && unknownCodes === 0;
  const effectSummary = countsAvailable ? summarizeSemanticIssues(mappedIssues) : null;
  const reasoningTokens = finiteNumberOrNull(rawProbe.reasoningTokens);
  const reasoningTokenSource = reasoningTokens !== null ? "facade_usage" : "unavailable";
  const jsonParsedFirstPass = noFirstCompletion ? null : schemaValidFirstPass ? true : null;
  const strictCompliantFirstPass = noFirstCompletion
    ? null
    : schemaValidFirstPass && semanticViolationCount === 0;
  const finalUsable = rawProbe.status === "succeeded";
  const strictCompliantFinal = finalUsable && semanticViolationCount === 0;
  const derivation = {
    jsonParsedFirstPass: noFirstCompletion ? "unavailable" : schemaValidFirstPass ? "derived" : "unavailable",
    schemaValidFirstPass: noFirstCompletion ? "unavailable" : "derived",
    strictCompliantFirstPass: noFirstCompletion ? "unavailable" : "derived",
    finalUsable: "derived",
    strictCompliantFinal: "derived",
    semanticViolationCount: "derived",
    rejectedItemCount: countsAvailable ? "derived" : "unavailable",
    rejectedItemCountByKind: countsAvailable ? "derived" : "unavailable",
    droppedFieldCount: countsAvailable ? "derived" : "unavailable",
    reasoningTokenSource: "derived",
  };
  return {
    promptId: typeof rawProbe.promptId === "string" ? rawProbe.promptId : "",
    category: typeof rawProbe.category === "string" ? rawProbe.category : "",
    mode: typeof rawProbe.mode === "string" ? rawProbe.mode : "opening",
    status: typeof rawProbe.status === "string" ? rawProbe.status : "failed",
    errorCode: typeof rawProbe.errorCode === "string" ? rawProbe.errorCode : null,
    latencyMs: finiteNumberOrNull(rawProbe.latencyMs),
    finishReason: typeof rawProbe.finishReason === "string" ? rawProbe.finishReason : null,
    promptTokens: finiteNumberOrNull(rawProbe.promptTokens),
    outputTokens: finiteNumberOrNull(rawProbe.outputTokens),
    reasoningTokens,
    reasoningTokenSource,
    contextLimit: finiteNumberOrNull(rawProbe.contextLimit),
    outputLimit: finiteNumberOrNull(rawProbe.outputLimit),
    unknownContextLimit: rawProbe.unknownContextLimit === true,
    jsonParsedFirstPass,
    schemaValidFirstPass,
    strictCompliantFirstPass,
    repairAttempted: rawProbe.repairAttempted === true,
    repairSucceeded: rawProbe.repairSucceeded === true,
    finalUsable,
    strictCompliantFinal,
    semanticViolationCount,
    rejectedItemCount: effectSummary ? effectSummary.rejectedItemCount : null,
    rejectedItemCountByKind: effectSummary ? effectSummary.rejectedItemCountByKind : null,
    droppedFieldCount: effectSummary ? effectSummary.droppedFieldCount : null,
    semanticErrorCodes: mappedIssues,
    capacityFailure: rawProbe.capacityFailure === true,
    structure: isRecord(rawProbe.structure) ? rawProbe.structure : null,
    derivation,
  };
}

export function rescoreReport(rawReport, options = {}) {
  if (!isRecord(rawReport) || !Array.isArray(rawReport.probes)) {
    throw new Error("The report does not have a probes array.");
  }
  if (rawReport.probes.length === 0) {
    throw new Error("The report has no probes to rescore.");
  }
  if (!rawReport.probes.every((probe) => isRecord(probe) && Object.hasOwn(probe, "firstPassCompliant"))) {
    throw new Error(
      "The report does not have raw-v1 per-probe fields (firstPassCompliant). Do not rescore an already rescored report.",
    );
  }
  const entries = rawReport.probes.map(rescoreProbe);
  const countsUnavailable = entries.some((entry) => entry.derivation.rejectedItemCount === "unavailable");
  const derivedFields = [
    "jsonParsedFirstPass (when schemaValidFirstPass is true)",
    "schemaValidFirstPass",
    "strictCompliantFirstPass",
    "finalUsable",
    "strictCompliantFinal",
    "semanticViolationCount",
    "rejectedItemCount",
    "rejectedItemCountByKind",
    "droppedFieldCount",
    "reasoningTokenSource",
    "semanticErrorCodes.effect",
    "semanticErrorCodes.itemKind",
  ];
  const unavailableFields = ["jsonParsedFirstPass (when v1 firstPassCompliant was false)"];
  if (entries.some((entry) => entry.derivation.schemaValidFirstPass === "unavailable")) {
    unavailableFields.push(
      "first-pass booleans (when no first completion was received: timeout, cancel, or early provider error)",
    );
  }
  if (countsUnavailable) {
    unavailableFields.push(
      "rejectedItemCount, rejectedItemCountByKind, droppedFieldCount (when semanticErrorCodes is incomplete or contains an unknown code)",
    );
  }
  return buildReport({
    generatedAt: rawReport.generatedAt,
    engine: rawReport.engine,
    tavolaVersion: rawReport.tavola?.version,
    campaignId: rawReport.campaignId,
    connectionId: rawReport.connectionId,
    model: rawReport.model,
    label: rawReport.label,
    reasoningEffort: rawReport.reasoningEffort,
    requestedCount: rawReport.requestedCount,
    previous: rawReport.previous,
    rescore: {
      source: "raw-v1",
      newModelCalls: 0,
      rescoredAt: options.rescoredAt ?? null,
      rawReportSha256: options.rawReportSha256 ?? null,
      derivedFields,
      unavailableFields,
    },
    entries,
  });
}
