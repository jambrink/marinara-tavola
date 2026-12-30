// Pure step selection with prerequisite resolution for the platform runner.
//
// TAVOLA_PLATFORM_STEPS names the flows the operator wants to run. Selecting
// any flow that needs an installed package automatically includes the minimal
// catalog/install preparation exactly once, in canonical order, with no
// unrelated flows. Unknown ids fail clearly. Full runs (no selection) keep
// the canonical order of every registered step.

// Parses a TAVOLA_PLATFORM_STEPS value into trimmed, non-empty ids.
export function parseRequestedStepIds(envValue) {
  return String(envValue ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

// Resolves the requested ids against the registered steps. Each step may
// declare `requires` (ids that must run before it). The result contains every
// requested step plus its transitive prerequisites, deduplicated, in the
// canonical order of the steps array. Throws on unknown ids.
export function resolveStepSelection(requestedIds, steps) {
  const known = new Map(steps.map((step) => [step.id, step]));
  const unknown = [...new Set(requestedIds)].filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown platform steps: ${unknown.join(", ")}`);
  }
  const wanted = new Set();
  const include = (id) => {
    if (wanted.has(id)) return;
    wanted.add(id);
    for (const prerequisite of known.get(id).requires ?? []) include(prerequisite);
  };
  for (const id of requestedIds) include(id);
  return steps.filter((step) => wanted.has(step.id));
}
