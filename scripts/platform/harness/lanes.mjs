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
// Step grouping: cp7_art and cp8_art must run in SEPARATE lanes. Both create
// an image-model connection named "CP7 Dedicated Image Model" and related
// fixtures. Running them sequentially on one Engine (the pre-rank7 serial
// full-run order) makes cp8_art fail deterministically: the connection picker
// cannot resolve the duplicate-named row. Each lane has its own isolated
// Engine, so separate lanes give each step a fresh Engine where it passes.
// Evidence: docs/evidence/tavola-ui/platform-harness/rank7-worker7/.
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

// Steps that must run in separate lanes. cp7_art and cp8_art conflict when
// run sequentially on one Engine (duplicate connection display name breaks
// the cp8 connection picker); separate lanes give each a fresh Engine.
export const DEFAULT_MUST_BE_SEPARATE = Object.freeze([["cp7_art", "cp8_art"]]);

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
// Steps listed together in `serializedTogether` land in the same lane. Steps
// listed in `mustBeSeparate` groups land in different lanes. The greedy
// balance assigns each step (or serialized group) to the lane with the lowest
// current estimated weight, using `estimatedSeconds` when provided, while
// respecting the separation constraint.
//
// `catalog` and `install` are prerequisites of every browser flow. Each lane
// that runs any flow must run them against its own Engine, so the partition
// adds them to every non-empty lane automatically when `includePrerequisites`
// is true (the default).
//
// Returns an array of { laneIndex, stepIds } in lane order. Throws when a
// serialized group names an unknown step, when a step appears in two
// serialized groups, or when a must-be-separate group cannot be satisfied
// (fewer lanes than group members).
export function partitionStepsIntoLanes(stepIds, laneCount, options = {}) {
  const {
    estimatedSeconds = {},
    serializedTogether = DEFAULT_SERIALIZED_TOGETHER,
    mustBeSeparate = DEFAULT_MUST_BE_SEPARATE,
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

  // Map each step to its must-be-separate group index (or -1).
  const separateGroupOf = new Map();
  for (let g = 0; g < mustBeSeparate.length; g += 1) {
    const members = mustBeSeparate[g];
    if (members.length > laneCount) {
      throw new Error(
        `Must-be-separate group [${members.join(", ")}] has ${members.length} members but only ${laneCount} lanes.`,
      );
    }
    for (const id of members) {
      if (!known.has(id)) throw new Error(`Must-be-separate step "${id}" is not in the step list.`);
      separateGroupOf.set(id, g);
    }
  }

  const groupWeight = (group) => group.reduce((sum, id) => sum + (Number(estimatedSeconds[id]) || 0), 0);

  // Sort groups by descending weight so the greedy balance places the
  // heaviest groups first.
  const sorted = groups
    .map((group, index) => ({ group, index, weight: groupWeight(group) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index);

  const laneWeights = new Array(laneCount).fill(0);
  const laneGroups = Array.from({ length: laneCount }, () => []);
  // Track which lanes already hold a member of each must-be-separate group.
  const separateLanesUsed = mustBeSeparate.map(() => new Set());

  for (const entry of sorted) {
    // The separation group of this entry's first step (all steps in a
    // serialized group share the same constraint; serialized groups and
    // must-be-separate groups must not overlap).
    const sepGroup = separateGroupOf.get(entry.group[0]) ?? -1;
    let target = -1;
    for (let i = 0; i < laneCount; i += 1) {
      if (sepGroup >= 0 && separateLanesUsed[sepGroup].has(i)) continue;
      if (target === -1 || laneWeights[i] < laneWeights[target]) target = i;
    }
    if (target === -1) {
      throw new Error(
        `Cannot place step "${entry.group[0]}": all lanes already hold a must-be-separate sibling.`,
      );
    }
    laneGroups[target].push(entry.group);
    laneWeights[target] += entry.weight;
    if (sepGroup >= 0) separateLanesUsed[sepGroup].add(target);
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
// the parsed platform-results.json of one lane child. The merge fails when:
// - a required step is missing from every lane,
// - a step appears in more than one lane (unless it is in `deduplicateIds`),
// - a lane did not complete (runState !== "completed"),
// - a lane reports a failed status.
//
// Prerequisite steps (catalog, install) run in every lane against that lane's
// own Engine. Pass them in `deduplicateIds` so the merge keeps the first
// occurrence and does not report a duplicate.
//
// Returns { ok, steps, lanes, errors }. `steps` is the merged step record list
// in the order of `expectedStepIds` followed by any extra records (for
// example the per-lane secrets_scan) appended after. `lanes` records each
// lane's id, status, duration, and step ids.
export function mergeLaneResults(laneResultsList, expectedStepIds, options = {}) {
  const { deduplicateIds = [] } = options;
  const dedupSet = new Set(deduplicateIds);
  const errors = [];
  const lanes = [];
  const stepsById = new Map();
  const duplicates = new Set();

  for (const laneResult of laneResultsList) {
    const laneId = laneResult.laneId ?? "unknown";
    const laneStatus = laneResult.results?.status ?? "unknown";
    const laneRunState = laneResult.results?.runState ?? "unknown";
    const laneSteps = laneResult.results?.steps ?? [];
    lanes.push({
      laneId,
      status: laneStatus,
      runState: laneRunState,
      durationMs: laneResult.durationMs ?? null,
      stepIds: laneSteps.map((step) => step.id),
    });
    if (laneRunState !== "completed") {
      errors.push(`Lane ${laneId} did not complete (runState: ${laneRunState}).`);
    }
    if (laneStatus !== "passed") {
      errors.push(`Lane ${laneId} reported status ${laneStatus}.`);
    }
    for (const step of laneSteps) {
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
  // Extra records (for example per-lane secrets_scan entries) append after the
  // canonical steps, keyed by lane to stay distinct.
  for (const [id, entry] of stepsById) {
    merged.push(entry);
  }

  return { ok: errors.length === 0, steps: merged, lanes, errors };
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
