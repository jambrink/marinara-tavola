// Required-assertion recording and checking for the platform proof.
//
// Flows record assertion outcomes through a recorder attached to the step
// context. The runner compares the recorded IDs with a checked-in manifest per
// flow (scripts/platform/harness/manifests/<flowId>.json). Missing required
// IDs, failed assertions, and not_applicable outcomes that the manifest does
// not explicitly allow fail the step. Flows without a manifest report
// "not declared" rather than a fabricated count.
//
// The mechanism is deliberately small: a recorder that appends {id, outcome,
// detail} records, a JSON manifest loader, and a pure checker function. It is
// not a test framework; flows keep using node:assert for their checks and
// record the outcome of each required assertion alongside.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFESTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "manifests");

export const ASSERTION_OUTCOMES = new Set(["pass", "fail", "not_applicable"]);

export function createAssertionRecorder() {
  const outcomes = [];
  return {
    record(id, outcome, detail) {
      if (typeof id !== "string" || id.trim().length === 0) {
        throw new Error("Assertion id must be a non-empty string.");
      }
      if (!ASSERTION_OUTCOMES.has(outcome)) {
        throw new Error(`Unknown assertion outcome "${outcome}" for "${id}".`);
      }
      if (outcome === "not_applicable" && (typeof detail !== "string" || detail.trim().length === 0)) {
        throw new Error(`Assertion "${id}" is not_applicable and needs a written justification.`);
      }
      outcomes.push({
        id: id.trim(),
        outcome,
        ...(detail !== undefined ? { detail: String(detail) } : {}),
      });
    },
    results() {
      return outcomes.map((entry) => ({ ...entry }));
    },
  };
}

// Loads the checked-in manifest for a flow. Returns null when no manifest
// exists for the flow id, which the runner reports as "not declared".
export async function loadRequiredAssertions(flowId) {
  const filePath = path.join(MANIFESTS_DIR, `${flowId}.json`);
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Assertion manifest ${flowId}.json is not valid JSON.`);
  }
  if (parsed.flow !== flowId) {
    throw new Error(`Assertion manifest ${flowId}.json declares flow "${parsed.flow}".`);
  }
  if (
    !Array.isArray(parsed.required) ||
    parsed.required.length === 0 ||
    parsed.required.some((id) => typeof id !== "string" || id.trim().length === 0)
  ) {
    throw new Error(`Assertion manifest ${flowId}.json needs a non-empty "required" string array.`);
  }
  const allowNotApplicable = Array.isArray(parsed.allowNotApplicable)
    ? parsed.allowNotApplicable.filter((id) => typeof id === "string")
    : [];
  for (const id of allowNotApplicable) {
    if (!parsed.required.includes(id)) {
      throw new Error(
        `Assertion manifest ${flowId}.json allows not_applicable for "${id}" which is not in "required".`,
      );
    }
  }
  return {
    flow: flowId,
    required: [...new Set(parsed.required.map((id) => id.trim()))],
    allowNotApplicable: new Set(allowNotApplicable),
  };
}

// Pure comparison of recorded outcomes against a manifest. Returns a result
// object the runner stores on the step and the summary renders.
export function checkRequiredAssertions(manifest, recorded) {
  const byId = new Map();
  for (const entry of recorded) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const missing = [];
  const failed = [];
  const notApplicable = [];
  const disallowedNotApplicable = [];
  let passed = 0;
  for (const id of manifest.required) {
    const entry = byId.get(id);
    if (!entry) {
      missing.push(id);
      continue;
    }
    if (entry.outcome === "pass") {
      passed += 1;
    } else if (entry.outcome === "fail") {
      failed.push(id);
    } else if (entry.outcome === "not_applicable") {
      notApplicable.push(id);
      if (!manifest.allowNotApplicable.has(id)) disallowedNotApplicable.push(id);
    }
  }
  const requiredSet = new Set(manifest.required);
  const extra = [...byId.keys()].filter((id) => !requiredSet.has(id));
  const ok = missing.length === 0 && failed.length === 0 && disallowedNotApplicable.length === 0;
  return {
    ok,
    declared: true,
    required: manifest.required.length,
    passed,
    missing,
    failed,
    notApplicable,
    disallowedNotApplicable,
    extra,
  };
}

// Formats the assertion check as a short "required: N/N" string for progress
// lines and the summary. Flows without a manifest report "not declared".
export function formatRequired(check) {
  if (!check || check.declared !== true) return "not declared";
  return `${check.passed}/${check.required}`;
}
