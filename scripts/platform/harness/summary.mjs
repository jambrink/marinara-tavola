// Platform summary generation from actual step, phase, and assertion records.
//
// The narrative is generated from the structured results the runner recorded,
// not from hand-written prose claims in flow return values. Each step reports
// its status, duration, nested phases with their own timings and failure
// evidence, and required assertion counts as "required: N/N". A missing
// manifest is a failure and is reported as such, never as a passing
// "not declared". Environment and cleanup facts are kept. Hand-written flow
// summaries stay in platform-results.json for machine reading but are not
// repeated here, because prose claims can overstate what actually ran.

import { formatRequired } from "./assertions.mjs";

function capabilityText(capabilityApi) {
  if (capabilityApi && typeof capabilityApi === "object") {
    return `${capabilityApi.major}.${capabilityApi.minor}`;
  }
  return capabilityApi ?? "unknown";
}

function renderAssertionBlock(check, lines, indent = "") {
  if (!check) {
    lines.push(`${indent}- Required assertions: no record`);
    return;
  }
  if (check.declared !== true) {
    // A missing manifest is a failure, not a passing "not declared".
    lines.push(`${indent}- Required assertions: MISSING MANIFEST (run fails)`);
    if (check.error) lines.push(`${indent}- Manifest error: ${check.error}`);
    return;
  }
  lines.push(`${indent}- Required assertions: ${formatRequired(check)}`);
  if (check.missing.length > 0) lines.push(`${indent}- Missing required IDs: ${check.missing.join(", ")}`);
  if (check.failed.length > 0) lines.push(`${indent}- Failed assertion IDs: ${check.failed.join(", ")}`);
  if (check.notApplicable.length > 0) {
    lines.push(`${indent}- Not applicable: ${check.notApplicable.join(", ")}`);
  }
  if (check.disallowedNotApplicable.length > 0) {
    lines.push(`${indent}- Disallowed not_applicable: ${check.disallowedNotApplicable.join(", ")}`);
  }
}

function renderFailureEvidence(evidence, lines, indent = "") {
  if (!evidence) return;
  const traces = evidence.traceFiles ?? (evidence.traceFile ? [evidence.traceFile] : []);
  const traceText = traces.length > 0 ? ` (traces: ${traces.join(", ")})` : "";
  lines.push(`${indent}- Failure evidence captured${traceText}; see platform-results.json`);
  if (evidence.activeWait) lines.push(`${indent}  Active wait: ${evidence.activeWait}`);
  const scopes = evidence.activeScopes ?? [];
  if (scopes.length > 0) {
    lines.push(`${indent}  Scope path: ${scopes.map((scope) => scope.label).join(" > ")}`);
  }
}

function renderPhase(phase, lines, depth) {
  const indent = "  ".repeat(depth);
  lines.push(
    `${indent}- Phase ${phase.id}: ${phase.status} (${phase.durationMs} ms)${phase.title ? ` — ${phase.title}` : ""}`,
  );
  if (phase.error) lines.push(`${indent}  Error: ${phase.error}`);
  if (phase.assertions) renderAssertionBlock(phase.assertions, lines, `${indent}  `);
  renderFailureEvidence(phase.failureEvidence, lines, `${indent}  `);
  for (const child of phase.phases ?? []) renderPhase(child, lines, depth + 1);
}

export function summaryMarkdown(results) {
  const lines = ["# Tavola platform proof", "", `Status: ${results.status}.`, ""];

  lines.push("## Environment", "");
  lines.push(`- Tier: ${results.tier ?? "full"}`);
  lines.push(`- Engine commit: ${results.engine?.commit ?? "unknown"}`);
  lines.push(`- Engine version: ${results.engine?.version ?? "unknown"}`);
  lines.push(`- Capability API: ${capabilityText(results.engine?.capabilityApi)}`);
  lines.push(`- Tavola version: ${results.tavola?.version ?? "unknown"}`);
  lines.push(`- Artifact SHA-256: ${results.tavola?.artifactSha256 ?? "unknown"}`);
  lines.push(`- Artifact bytes: ${results.tavola?.artifactBytes ?? "unknown"}`);
  if (results.mode) {
    lines.push(`- Mode: ${results.mode}`);
  }
  if (results.wallDurationMs !== undefined) {
    lines.push(`- Wall duration: ${results.wallDurationMs} ms`);
  }
  if (results.preparation?.durationMs !== undefined) {
    lines.push(`- Preparation: ${results.preparation.durationMs} ms`);
  }
  if (results.preparation?.engineStartupMs !== undefined) {
    lines.push(`- Engine startup: ${results.preparation.engineStartupMs} ms`);
  }
  lines.push("");

  if (Array.isArray(results.lanes) && results.lanes.length > 0) {
    lines.push("## Lanes", "");
    for (const lane of results.lanes) {
      lines.push(
        `- ${lane.laneId}: ${lane.status} (${lane.durationMs ?? "?"} ms; steps: ${(lane.stepIds ?? []).join(", ")})`,
      );
      for (const excluded of lane.excludedSteps ?? []) {
        lines.push(`  - ${excluded.id}: ${excluded.status} (${excluded.durationMs ?? "?"} ms, lane-local)`);
      }
    }
    lines.push("");
  }
  if (Array.isArray(results.mergeErrors) && results.mergeErrors.length > 0) {
    lines.push("## Merge errors", "");
    for (const error of results.mergeErrors) {
      lines.push(`- ${error}`);
    }
    lines.push("");
  }

  lines.push("## Steps", "");
  results.steps.forEach((step, index) => {
    lines.push(`### ${index + 1}. ${step.id}`, "");
    lines.push(`- Title: ${step.title}`);
    lines.push(`- Status: ${step.status}`);
    lines.push(`- Duration: ${step.durationMs} ms`);
    if (step.laneId) lines.push(`- Lane: ${step.laneId}`);
    renderAssertionBlock(step.assertions, lines);
    if (step.error) lines.push(`- Error: ${step.error}`);
    renderFailureEvidence(step.failureEvidence, lines);
    for (const phase of step.phases ?? []) renderPhase(phase, lines, 0);
    lines.push("");
  });

  lines.push("## Cleanup", "");
  for (const [key, value] of Object.entries(results.cleanup ?? {})) {
    lines.push(`- ${key}: ${value}`);
  }
  lines.push("");

  lines.push("## Evidence files", "");
  for (const file of results.evidenceFiles ?? []) {
    lines.push(`- ${file}`);
  }
  lines.push("");
  lines.push("Artifact sizes and SHA-256 hashes for every current-run file are in platform-artifacts.json.");
  return `${lines.join("\n")}\n`;
}
