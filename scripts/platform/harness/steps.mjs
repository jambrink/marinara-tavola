// Pure step selection with prerequisite resolution for the platform runner.
//
// TAVOLA_PLATFORM_STEPS names the flows the operator wants to run. Selecting
// any flow that needs an installed package automatically includes the minimal
// catalog/install preparation exactly once, in canonical order, with no
// unrelated flows. Unknown ids fail clearly. Full runs (no selection) keep
// the canonical order of every registered step.
//
// Tiers: the runner runs one of two tiers. The full tier (default) runs every
// registered step except the fast-only smokes. The fast tier runs the base
// fast scope (the steps flagged fastBase: catalog, install, and the compact
// smokes). In the fast tier TAVOLA_PLATFORM_STEPS adds optional modules to
// the base scope, so a routine checkpoint that touches one area still proves
// the compact core. In the full tier TAVOLA_PLATFORM_STEPS keeps its filtering
// meaning: exactly the named steps plus their prerequisites.

export const PLATFORM_TIERS = Object.freeze(["full", "fast"]);

// Parses a tier value (--tier flag or TAVOLA_PLATFORM_TIER). Empty means the
// full tier. Unknown values fail clearly.
export function parsePlatformTier(value) {
  const tier = String(value ?? "")
    .trim()
    .toLowerCase();
  if (tier === "") return "full";
  if (PLATFORM_TIERS.includes(tier)) return tier;
  throw new Error(`Unknown platform tier "${value}". Expected one of: ${PLATFORM_TIERS.join(", ")}.`);
}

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

// Resolves the steps that run for one tier plus an optional step selection.
//
// Step entries may carry two flags:
// - fastBase: the step belongs to the base fast scope.
// - fastOnly: the step runs only when the fast tier or an explicit selection
//   names it, never in a default full run.
//
// full tier, no selection: every step except fastOnly steps, in canonical
// order. full tier with a selection: exactly the named steps plus transitive
// prerequisites (the historical filtering meaning). fast tier: the fastBase
// steps plus any named steps, with transitive prerequisites, deduplicated, in
// canonical order. Unknown ids fail through resolveStepSelection.
export function resolveTierSteps({ tier, requestedIds, steps }) {
  const parsedTier = parsePlatformTier(tier);
  if (parsedTier === "fast") {
    const baseIds = steps.filter((step) => step.fastBase === true).map((step) => step.id);
    const wanted = requestedIds.length > 0 ? [...baseIds, ...requestedIds] : baseIds;
    return resolveStepSelection(wanted, steps);
  }
  if (requestedIds.length === 0) {
    return steps.filter((step) => step.fastOnly !== true);
  }
  return resolveStepSelection(requestedIds, steps);
}
