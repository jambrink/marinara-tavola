// Platform summary generation from actual step, phase, and assertion records.
//
// The narrative is generated from the structured results the runner recorded,
// not from hand-written prose claims in flow return values. Each step reports
// its status, duration, nested phases with their own timings, and required
// assertion counts as "required: N/N" (or "not declared" when the flow has no
// checked-in manifest). Environment and cleanup facts are kept. Hand-written
// flow summaries stay in platform-results.json for machine reading but are not
// repeated here, because prose claims can overstate what actually ran.

import { formatRequired } from "./assertions.mjs";

function capabilityText(capabilityApi) {
  if (capabilityApi && typeof capabilityApi === "object") {
    return `${capabilityApi.major}.${capabilityApi.minor}`;
  }
  return capabilityApi ?? "unknown";
}

function renderAssertionBlock(check, lines, indent = "") {
  if (!check || check.declared !== true) {
    lines.push(`${indent}- Required assertions: not declared (no checked-in manifest for this flow)`);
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

function renderPhase(phase, lines, depth) {
  const indent = "  ".repeat(depth);
  lines.push(
    `${indent}- Phase ${phase.id}: ${phase.status} (${phase.durationMs} ms)${phase.title ? ` — ${phase.title}` : ""}`,
  );
  if (phase.error) lines.push(`${indent}  Error: ${phase.error}`);
  if (phase.assertions) renderAssertionBlock(phase.assertions, lines, `${indent}  `);
  for (const child of phase.phases ?? []) renderPhase(child, lines, depth + 1);
}

export function summaryMarkdown(results) {
  const lines = ["# Tavola platform proof", "", `Status: ${results.status}.`, ""];

  lines.push("## Environment", "");
  lines.push(`- Engine commit: ${results.engine?.commit ?? "unknown"}`);
  lines.push(`- Engine version: ${results.engine?.version ?? "unknown"}`);
  lines.push(`- Capability API: ${capabilityText(results.engine?.capabilityApi)}`);
  lines.push(`- Tavola version: ${results.tavola?.version ?? "unknown"}`);
  lines.push(`- Artifact SHA-256: ${results.tavola?.artifactSha256 ?? "unknown"}`);
  lines.push(`- Artifact bytes: ${results.tavola?.artifactBytes ?? "unknown"}`);
  if (results.preparation?.durationMs !== undefined) {
    lines.push(`- Preparation: ${results.preparation.durationMs} ms`);
  }
  if (results.preparation?.engineStartupMs !== undefined) {
    lines.push(`- Engine startup: ${results.preparation.engineStartupMs} ms`);
  }
  lines.push("");

  lines.push("## Steps", "");
  results.steps.forEach((step, index) => {
    lines.push(`### ${index + 1}. ${step.id}`, "");
    lines.push(`- Title: ${step.title}`);
    lines.push(`- Status: ${step.status}`);
    lines.push(`- Duration: ${step.durationMs} ms`);
    renderAssertionBlock(step.assertions, lines);
    if (step.error) lines.push(`- Error: ${step.error}`);
    if (step.failureEvidence) {
      lines.push(
        `- Failure evidence captured${step.failureEvidence.traceFile ? ` (trace: ${step.failureEvidence.traceFile})` : ""}; see platform-results.json`,
      );
    }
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
