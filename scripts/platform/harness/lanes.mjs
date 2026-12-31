// Pure lane partitioning and merge logic for parallel full-tier runs.
//
// The full tier runs its steps in a small number of isolated lanes. Each lane
// is a separate runner process with its own Engine, DATA_DIR, work directory,
// evidence subdirectory, browser, scripted provider, catalog server,
// credentials, and port sub-range. The Engine checkout is read-only and
// shared. Lanes never share mutable state, so they run concurrently without
// locks.
//
// Port safety: the registered probe range (20000-39000) is divided into
// non-overlapping sub-ranges, one per lane. Two lanes can never probe the same
// port because their ranges are disjoint. This replaces any reliance on two
// concurrent findFreePort calls happening to choose differently. The catalog
// server, its CONNECT proxy, and the scripted provider bind ephemeral ports
// (listen(0)) in the OS dynamic range, which does not overlap the registered
// range, so they need no coordination.
//
// Step grouping: the partition balances steps across lanes by estimated
// duration. Every flow owns its fixtures and uses unique names for its global
// Engine resources, so any step can run after any other step on one Engine.
// Lane assignment is a performance choice, not a fixture-isolation requirement.
//
// Merge: the parent reads each lane's platform-results.json, collects the step
// records, and merges them into canonical full-step order. A missing or
// duplicated required step fails the merge. The parent also records lane ids,
// durations, and per-lane status.

// The registered probe range from support.mjs. Keep in sync.
export const REGISTERED_PORT_MIN = 20_000;
export const REGISTERED_PORT_MAX = 39_000;

// Default lane count for the full tier. Three lanes keep the slowest lane
// near six minutes against the rank6 accepted per-step timings, inside the
// 8-10 minute target with margin. Two lanes project near ten minutes with no
// margin for full-run variance, so three is the default.
export const DEFAULT_LANE_COUNT = 3;

// Serialized-together groups are supported by the partition function for
// steps that genuinely must share one Engine, but the default full-tier
// partition has none: every step runs on its own lane's fresh Engine.
export const DEFAULT_SERIALIZED_TOGETHER = Object.freeze([]);

// Returns the exclusive port sub-range { min, max } for a lane. The ranges are
// disjoint across lanes and together cover the registered range. Throws when
// the lane index is out of range or the lane count would make a sub-range
// empty.
export function lanePortRange(
  laneIndex,
  laneCount,
  rangeMin = REGISTERED_PORT_MIN,
  rangeMax = REGISTERED_PORT_MAX,
) {
  if (!Number.isInteger(laneIndex) || !Number.isInteger(laneCount)) {
    throw new Error("laneIndex and laneCount must be integers.");
  }
  if (laneCount < 1) throw new Error("laneCount must be at least 1.");
  if (laneIndex < 0 || laneIndex >= laneCount) {
    throw new Error(`laneIndex ${laneIndex} is out of range for ${laneCount} lanes.`);
  }
  const total = rangeMax - rangeMin + 1;
  const perLane = Math.floor(total / laneCount);
  if (perLane < 1) throw new Error("laneCount is too large for the port range.");
  const min = rangeMin + laneIndex * perLane;
  const max = laneIndex === laneCount - 1 ? rangeMax : min + perLane - 1;
  return { min, max };
}

// Partitions step ids into lanes. Every step appears in exactly one lane.
// Steps listed together in `serializedTogether` land in the same lane. The
// greedy balance assigns each step (or serialized group) to the lane with the
// lowest current estimated weight, using `estimatedSeconds` when provided.
//
// `catalog` and `install` are prerequisites of every browser flow. Each lane
// that runs any flow must run them against its own Engine, so the partition
// adds them to every non-empty lane automatically when `includePrerequisites`
// is true (the default).
//
// Returns an array of { laneIndex, stepIds } in lane order. Throws when a
// serialized group names an unknown step or when a step appears in two
// serialized groups.
export function partitionStepsIntoLanes(stepIds, laneCount, options = {}) {
  const {
    estimatedSeconds = {},
    serializedTogether = DEFAULT_SERIALIZED_TOGETHER,
    includePrerequisites = true,
    prerequisiteIds = ["catalog", "install"],
  } = options;
  if (!Number.isInteger(laneCount) || laneCount < 1) {
    throw new Error("laneCount must be a positive integer.");
  }
  const known = new Set(stepIds);
  for (const id of prerequisiteIds) {
    if (!known.has(id)) throw new Error(`Prerequisite step "${id}" is not in the step list.`);
  }

  // Build groups: each serialized-together set forms one group; every other
  // step is its own group.
  const groupOf = new Map();
  const groups = [];
  for (const group of serializedTogether) {
    for (const id of group) {
      if (!known.has(id)) throw new Error(`Serialized step "${id}" is not in the step list.`);
      if (groupOf.has(id)) throw new Error(`Step "${id}" appears in two serialized groups.`);
    }
    const index = groups.length;
    groups.push([...group]);
    for (const id of group) groupOf.set(id, index);
  }
  for (const id of stepIds) {
    if (groupOf.has(id)) continue;
    if (prerequisiteIds.includes(id)) continue;
    groupOf.set(id, groups.length);
    groups.push([id]);
  }

  const groupWeight = (group) => group.reduce((sum, id) => sum + (Number(estimatedSeconds[id]) || 0), 0);

  // Sort groups by descending weight so the greedy balance places the
  // heaviest groups first.
  const sorted = groups
    .map((group, index) => ({ group, index, weight: groupWeight(group) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index);

  const laneWeights = new Array(laneCount).fill(0);
  const laneGroups = Array.from({ length: laneCount }, () => []);
  for (const entry of sorted) {
    let target = 0;
    for (let i = 1; i < laneCount; i += 1) {
      if (laneWeights[i] < laneWeights[target]) target = i;
    }
    laneGroups[target].push(entry.group);
    laneWeights[target] += entry.weight;
  }

  return laneGroups.map((groupsInLane, laneIndex) => {
    const ids = new Set();
    if (includePrerequisites && groupsInLane.length > 0) {
      for (const id of prerequisiteIds) ids.add(id);
    }
    for (const group of groupsInLane) {
      for (const id of group) ids.add(id);
    }
    // Canonical order: prerequisites first, then the original step order.
    const ordered = [
      ...prerequisiteIds.filter((id) => ids.has(id)),
      ...stepIds.filter((id) => ids.has(id) && !prerequisiteIds.includes(id)),
    ];
    return { laneIndex, stepIds: ordered };
  });
}

// Merges per-lane results into canonical full-step order. Each lane result is
// the parsed platform-results.json of one lane child plus the child process
// exit code the parent observed. The merge fails when:
// - a required step is missing from every lane,
// - a step appears in more than one lane (unless it is in `deduplicateIds`),
// - a lane did not complete (runState !== "completed"),
// - a lane reports a failed status,
// - a lane child process exited nonzero or with a null/missing exit code,
//   even when its results JSON says passed/completed. A lane that crashes
//   after its last results write must never produce a green merged proof.
//
// Prerequisite steps (catalog, install) run in every lane against that lane's
// own Engine. Pass them in `deduplicateIds` so the merge keeps the first
// occurrence and does not report a duplicate.
//
// Steps listed in `excludeStepIds` are collected under `excludedSteps` (keyed
// by lane id) instead of being merged into the steps list. The parent uses
// this for per-lane secrets_scan records: each lane scans its own evidence,
// and the parent adds one canonical secrets_scan over the merged evidence.
//
// Returns { ok, steps, lanes, errors, excludedSteps }. `steps` is the merged
// step record list in the order of `expectedStepIds` followed by any extra
// records appended after. `lanes` records each lane's id, status, duration,
// and step ids. `excludedSteps` maps lane id to the excluded step records.
export function mergeLaneResults(laneResultsList, expectedStepIds, options = {}) {
  const { deduplicateIds = [], excludeStepIds = [] } = options;
  const dedupSet = new Set(deduplicateIds);
  const excludeSet = new Set(excludeStepIds);
  const errors = [];
  const lanes = [];
  const stepsById = new Map();
  const duplicates = new Set();
  const excludedSteps = {};

  for (const laneResult of laneResultsList) {
    const laneId = laneResult.laneId ?? "unknown";
    const laneStatus = laneResult.results?.status ?? "unknown";
    const laneRunState = laneResult.results?.runState ?? "unknown";
    const laneSteps = laneResult.results?.steps ?? [];
    // The parent always records the observed child exit code (0 on clean
    // exit, -1 on spawn error, or the process code). Null/missing means the
    // parent never observed a clean exit, which is a failure regardless of
    // what the results JSON claims.
    const laneExitCode = laneResult.exitCode ?? null;
    lanes.push({
      laneId,
      status: laneStatus,
      runState: laneRunState,
      exitCode: laneExitCode,
      durationMs: laneResult.durationMs ?? null,
      stepIds: laneSteps.map((step) => step.id),
    });
    if (laneExitCode !== 0) {
      errors.push(
        `Lane ${laneId} child process exit code ${laneExitCode === null ? "null" : laneExitCode}; expected 0.`,
      );
    }
    if (laneRunState !== "completed") {
      errors.push(`Lane ${laneId} did not complete (runState: ${laneRunState}).`);
    }
    if (laneStatus !== "passed") {
      errors.push(`Lane ${laneId} reported status ${laneStatus}.`);
    }
    for (const step of laneSteps) {
      if (excludeSet.has(step.id)) {
        (excludedSteps[laneId] ??= []).push({ ...step, laneId });
        continue;
      }
      if (stepsById.has(step.id)) {
        if (dedupSet.has(step.id)) continue;
        duplicates.add(step.id);
        continue;
      }
      stepsById.set(step.id, { ...step, laneId });
    }
  }

  for (const id of duplicates) {
    errors.push(`Step "${id}" appears in more than one lane.`);
  }

  const merged = [];
  for (const id of expectedStepIds) {
    const entry = stepsById.get(id);
    if (!entry) {
      errors.push(`Required step "${id}" is missing from every lane.`);
      continue;
    }
    merged.push(entry);
    stepsById.delete(id);
  }
  // Extra records append after the canonical steps.
  for (const [id, entry] of stepsById) {
    merged.push(entry);
  }

  return { ok: errors.length === 0, steps: merged, lanes, errors, excludedSteps };
}

// Builds the environment for one lane child process. The parent sets these
// variables when spawning the child. The child reads them to configure its
// isolated directories, port range, credentials, and step selection.
export function buildLaneChildEnv({
  laneId,
  laneIndex,
  laneCount,
  stepIds,
  parentWorkDir,
  parentEvidenceDir,
  credentials,
  baseEnv = {},
}) {
  const portRange = lanePortRange(laneIndex, laneCount);
  return {
    ...baseEnv,
    TAVOLA_PLATFORM_LANE_ID: laneId,
    TAVOLA_PLATFORM_LANE_INDEX: String(laneIndex),
    TAVOLA_PLATFORM_LANE_COUNT: String(laneCount),
    TAVOLA_PLATFORM_LANE_STEPS: stepIds.join(","),
    TAVOLA_PLATFORM_WORK_DIR: `${parentWorkDir}/lane-${laneIndex}`,
    TAVOLA_PLATFORM_EVIDENCE_DIR: `${parentEvidenceDir}/lane-${laneIndex}`,
    TAVOLA_PLATFORM_PORT_MIN: String(portRange.min),
    TAVOLA_PLATFORM_PORT_MAX: String(portRange.max),
    TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON: JSON.stringify(credentials),
  };
}

// Parses the lane credentials JSON from the environment. Returns null when
// the variable is not set (serial or parent mode).
export function parseLaneCredentials(envValue) {
  if (!envValue) return null;
  try {
    const parsed = JSON.parse(envValue);
    if (
      typeof parsed?.username !== "string" ||
      typeof parsed?.password !== "string" ||
      typeof parsed?.scriptedApiKey !== "string"
    ) {
      throw new Error("missing fields");
    }
    return parsed;
  } catch {
    throw new Error("TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON is not valid lane credentials JSON.");
  }
}
