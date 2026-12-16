import { canonicalJsonLength } from "../src/core/canonical.ts";
import { checkIdFor } from "../src/core/check.ts";

export function addCauseLogEntries(base, count = 6) {
  const snapshot = structuredClone(base);
  const ref = checkIdFor(snapshot.storyPoint, snapshot.rngKey);
  while (snapshot.causeLog.length < count) {
    snapshot.causeLog.push({
      storyPoint: snapshot.storyPoint,
      pressureId: "pressure:1",
      ref,
      cause: "check_miss",
      filled: 1,
      segments: 4,
    });
  }
  return snapshot;
}

// Pads a valid snapshot with allowed NPC/fact records and valid cause entries
// until its canonical JSON length is close to targetLength (within the rules
// snapshot budget). Used by backup trimming round-trip fixtures.
export function padSnapshotNearBudget(base, targetLength, causeEntries = 6) {
  const snapshot = causeEntries > 0 ? addCauseLogEntries(base, causeEntries) : structuredClone(base);

  while (snapshot.npcs.length < 60) {
    const next = snapshot.counters.npc + 1;
    const candidate = {
      id: `npc:${next}`,
      name: "N".repeat(80),
      role: "R".repeat(120),
      summary: "S".repeat(600),
      appearance: "A".repeat(600),
      speech: "P".repeat(200),
      want: "W".repeat(300),
      nextAction: "X".repeat(300),
      status: "T".repeat(120),
    };
    const trial = {
      ...snapshot,
      counters: { ...snapshot.counters, npc: next },
      npcs: [...snapshot.npcs, candidate],
    };
    if ((canonicalJsonLength(trial) ?? Number.POSITIVE_INFINITY) > targetLength - 600) break;
    snapshot.counters.npc = next;
    snapshot.npcs.push(candidate);
  }

  while (snapshot.facts.length < 120) {
    const next = snapshot.counters.fact + 1;
    const candidate = { id: `fact:${next}`, text: "F".repeat(300), status: "active" };
    const trial = {
      ...snapshot,
      counters: { ...snapshot.counters, fact: next },
      facts: [...snapshot.facts, candidate],
    };
    if ((canonicalJsonLength(trial) ?? Number.POSITIVE_INFINITY) > targetLength - 380) break;
    snapshot.counters.fact = next;
    snapshot.facts.push(candidate);
  }

  let length = canonicalJsonLength(snapshot) ?? Number.POSITIVE_INFINITY;
  while (length < targetLength && snapshot.facts.length < 120) {
    const next = snapshot.counters.fact + 1;
    const candidate = { id: `fact:${next}`, text: "F", status: "active" };
    snapshot.facts.push(candidate);
    snapshot.counters.fact = next;
    const shortLength = canonicalJsonLength(snapshot) ?? Number.POSITIVE_INFINITY;
    if (shortLength > targetLength) {
      snapshot.facts.pop();
      snapshot.counters.fact = next - 1;
      break;
    }
    const extra = Math.min(299, targetLength - shortLength);
    if (extra > 0) {
      snapshot.facts[snapshot.facts.length - 1].text = "F".repeat(1 + extra);
      if ((canonicalJsonLength(snapshot) ?? Number.POSITIVE_INFINITY) > targetLength) {
        let low = 1;
        let high = 1 + extra;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          snapshot.facts[snapshot.facts.length - 1].text = "F".repeat(middle);
          if ((canonicalJsonLength(snapshot) ?? Number.POSITIVE_INFINITY) <= targetLength) low = middle;
          else high = middle - 1;
        }
        snapshot.facts[snapshot.facts.length - 1].text = "F".repeat(low);
      }
    }
    length = canonicalJsonLength(snapshot) ?? Number.POSITIVE_INFINITY;
    if (targetLength - length < 60) break;
  }
  return snapshot;
}
