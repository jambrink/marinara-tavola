import test from "node:test";
import assert from "node:assert/strict";
import { PITCH_SLATE_COUNT, parsePitchSlateResponse, renderPitch } from "../src/core/setup.ts";
import {
  PITCH_HISTORY_WINDOW_ENTRIES,
  PITCH_HISTORY_WORKING_SET_CODE_POINTS,
  boundPitchHistory,
  collectPitchHistory,
  makePitchSelectionRng,
  normalizeSelectionText,
  pitchNameFeatures,
  pitchNameSimilarity,
  pitchPairSimilarity,
  pitchSelectionSeedMaterial,
  pitchWordingSimilarity,
  selectPitchIndex,
  setupNameExclusions,
} from "../src/core/pitch-select.ts";

function candidate(overrides = {}) {
  return {
    start: "A flooded quay.",
    hook: "The locks stay shut.",
    play: "Find who holds the key.",
    directions: ["Follow the ledger.", "Watch the tide."],
    ...overrides,
  };
}

function slate(entries) {
  return { pitches: entries };
}

function fourCandidates() {
  const c = (start, t) =>
    candidate({
      start,
      hook: `The ${t} hook.`,
      play: `The ${t} play.`,
      directions: [`${t} one.`, `${t} two.`],
    });
  return [
    c("Alphaquay at dawn.", "alpha"),
    c("Brackenmoor at dusk.", "bracken"),
    c("Cinderfell at noon.", "cinder"),
    c("Dunmarrow at midnight.", "dun"),
  ];
}

test("slate parsing accepts exactly four complete candidates with per-pitch warnings", () => {
  const entries = fourCandidates();
  entries[0] = candidate({
    start: "Alphaquay at dawn.",
    hook: "The alpha hook.",
    play: "The alpha play.",
    directions: ["Alpha one.", "Alpha two.", "Alpha three.", "Alpha four."],
  });
  const parsed = parsePitchSlateResponse(slate(entries));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? null : parsed.errors));
  assert.equal(parsed.entries.length, PITCH_SLATE_COUNT);
  assert.equal(PITCH_SLATE_COUNT, 4);
  const expectedPitch = (e) => ({
    start: e.start,
    hook: e.hook,
    play: e.play,
    directions: e.directions.slice(0, 3),
  });
  for (const [index, entry] of parsed.entries.entries()) {
    assert.deepEqual(entry.pitch, expectedPitch(entries[index]));
    assert.equal(entry.rendered, renderPitch(entry.pitch));
  }
  assert.deepEqual(parsed.entries[0].warnings, ["Dropped 1 extra direction."]);
  assert.deepEqual(parsed.entries[1].warnings, []);
});

test("slate parsing keeps the existing per-pitch part limit inside every entry", () => {
  const long = candidate({ start: `Start ${"a".repeat(700)}` });
  const parsed = parsePitchSlateResponse(slate([long, candidate(), candidate(), candidate()]));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? null : parsed.errors));
  assert.ok(parsed.entries[0].pitch.start.length <= 600, "over-long parts keep the existing part cap");
});

test("slate parsing rejects wrong counts, wrong shapes, and single-pitch replies", () => {
  const hasCode = (parsed, code) => parsed.errors.some((error) => error.code === code);
  const wrongCount = parsePitchSlateResponse(slate([candidate(), candidate(), candidate()]));
  assert.equal(wrongCount.ok, false);
  assert.ok(hasCode(wrongCount, "slate.count"));
  const tooMany = parsePitchSlateResponse(slate([...fourCandidates(), candidate()]));
  assert.equal(tooMany.ok, false);
  assert.ok(hasCode(tooMany, "slate.count"));
  for (const value of [null, "text", 42, [candidate()]]) {
    const parsed = parsePitchSlateResponse(value);
    assert.equal(parsed.ok, false);
    assert.ok(hasCode(parsed, "slate.type"));
  }
  const extraKey = parsePitchSlateResponse({ ...slate(fourCandidates()), extra: true });
  assert.equal(extraKey.ok, false);
  assert.ok(hasCode(extraKey, "slate.shape"));
  const singlePitch = parsePitchSlateResponse(candidate());
  assert.equal(singlePitch.ok, false, "a single-pitch reply is malformed, never a fallback");
  assert.ok(hasCode(singlePitch, "slate.shape") && hasCode(singlePitch, "slate.count"));
});

test("slate parsing fails the whole slate on one malformed entry with a prefixed path", () => {
  const entries = fourCandidates();
  entries[2] = candidate({ start: "" });
  const parsed = parsePitchSlateResponse(slate(entries));
  assert.equal(parsed.ok, false, "no partial slate is accepted");
  const matches = (p, path, code) => p.errors.some((e) => e.path === path && e.code === code);
  assert.ok(matches(parsed, "pitches[2].start", "pitch.required"));
  const notObject = parsePitchSlateResponse(slate([candidate(), candidate(), 42, candidate()]));
  assert.equal(notObject.ok, false);
  assert.ok(matches(notObject, "pitches[2]", "pitch.type"));
});

test("wording similarity is normalized content-word 3-gram Jaccard", () => {
  const [alpha, bracken] = fourCandidates().map((entry) => renderPitch(entry));
  assert.equal(pitchWordingSimilarity(alpha, alpha), 1);
  assert.equal(pitchWordingSimilarity(alpha, bracken), 0);
  const noisy = alpha.replace(/\n/gu, " \n ").toUpperCase();
  assert.equal(pitchWordingSimilarity(alpha, noisy), 1, "normalization ignores case and whitespace");
});

test("an exact reused name is strongly penalized even when the wording differs", () => {
  const render = (start, hook) => renderPitch(candidate({ start, hook }));
  const history = render("Marrow & Sons chandlery at dawn.", "The chandlery hook.");
  const reusedSurname = render("A ragged clerk named Marrow waits.", "A different hook.");
  const fresh = renderPitch(fourCandidates()[2]);
  const reusedScore = pitchPairSimilarity(reusedSurname, history);
  assert.ok(reusedScore > pitchPairSimilarity(fresh, history), "exact name overlap raises the pair score");
  assert.ok(pitchNameSimilarity(reusedSurname, history) > 0, "the reused surname overlaps");
  assert.ok(reusedScore >= 0.5, "name overlap carries half the pair score");
  // The strictly worst candidate never reaches the least-similar half.
  const candidates = [reusedSurname, ...fourCandidates().map((entry) => renderPitch(entry))];
  const selection = selectPitchIndex(candidates, [history], { seedMaterial: "job-1" });
  assert.equal(selection.method, "least_similar");
  assert.notEqual(selection.index, 0);
});

test("name features strip possessives, keep internal apostrophes, and skip common openers", () => {
  const render = (start, hook, extra) => renderPitch(candidate({ ...extra, start, hook }));
  const history = render("Brackenmoor harbor under Aldric Vane.", "Aldric waits by the boathouse.");
  const possessive = render(
    "Vane's mercenaries raid Cinderfell and Mara Quill.",
    "Brackenmoor’s watch ignores O'Brien’s warning.",
  );
  const features = pitchNameFeatures(possessive);
  for (const k of ["vane", "brackenmoor", "cinderfell", "mara", "quill", "o brien"])
    assert.ok(features.has(k), k);
  assert.equal(features.has("vane s") || features.has("brackenmoor s"), false);
  assert.ok(pitchNameSimilarity(possessive, history) > 0, "possessive town and surname overlap history");
  const fresh = renderPitch(fourCandidates()[2]);
  assert.ok(pitchPairSimilarity(possessive, history) > pitchPairSimilarity(fresh, history));
  assert.ok(pitchNameSimilarity("Start: O'Brien's boat.", "Start: O'Brien waits.") > 0);
  assert.equal(pitchNameSimilarity("Start: O'Brien's boat.", "Start: Brien waits."), 0);

  const hookA = "Something stirs. Across tides, Once bells.";
  const hookB = "Something falls. Across waves, Once horns.";
  const left = render("Dunmarrow, Tomas Vell.", hookA, { play: "Row.", directions: ["Go.", "Run."] });
  const right = render("Cinderfell, Petra Morcant.", hookB, {
    play: "Climb.",
    directions: ["Sit.", "Rest."],
  });
  assert.equal(pitchNameSimilarity(left, right), 0, "Something/Across/Once create no name overlap");
  assert.equal(pitchPairSimilarity(left, right), 0, "different real names and wording have zero overlap");
});

test("setup-supplied names including the player character are excluded from overlap", () => {
  const exclusions = setupNameExclusions({
    playerName: "Mira",
    chosenCharacterName: "Mira Sol",
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    playerDescription: "A ferry pilot.",
  });
  for (const name of ["mira", "sol", "flooded", "city"]) assert.ok(exclusions.includes(name), name);
  const withPlayer = renderPitch(candidate({ start: "Mira walks the quay." }));
  const historyWithPlayer = renderPitch(candidate({ start: "Mira waits inland." }));
  assert.ok(pitchNameSimilarity(withPlayer, historyWithPlayer) > 0);
  assert.equal(pitchNameSimilarity(withPlayer, historyWithPlayer, exclusions), 0);
  const sim = (ex) => pitchPairSimilarity(withPlayer, historyWithPlayer, ex);
  assert.ok(sim(exclusions) < sim([]), "excluding setup names lowers pair score");
});

test("selection is deterministic per seed material and uniform with no history", () => {
  const candidates = fourCandidates().map((entry) => renderPitch(entry));
  const first = selectPitchIndex(candidates, [], { seedMaterial: "job-1" });
  assert.deepEqual(selectPitchIndex(candidates, [], { seedMaterial: "job-1" }), first);
  assert.equal(first.method, "uniform");
  assert.ok(first.index >= 0 && first.index < candidates.length);
  const seen = new Set();
  for (let i = 0; i < 40; i += 1)
    seen.add(selectPitchIndex(candidates, [], { seedMaterial: `job-${i}` }).index);
  assert.equal(seen.size, candidates.length, "uniform draws cover every candidate across job ids");
  const [rngA, rngB] = [makePitchSelectionRng("job-1"), makePitchSelectionRng("job-1")];
  assert.deepEqual([rngA(), rngA()], [rngB(), rngB()], "the stream is deterministic");
  assert.notEqual(makePitchSelectionRng("job-1")(), makePitchSelectionRng("job-2")());
});

test("selection takes the two least similar and chooses uniformly between them", () => {
  const candidates = fourCandidates().map((entry) => renderPitch(entry));
  const history = [candidates[0], candidates[1]];
  for (let index = 0; index < 20; index += 1) {
    const selection = selectPitchIndex(candidates, history, { seedMaterial: `job-${index}` });
    assert.equal(selection.method, "least_similar");
    assert.ok(selection.index === 2 || selection.index === 3, "only the two least similar are selectable");
  }
  assert.deepEqual(
    selectPitchIndex(candidates, history, { seedMaterial: "job-7" }),
    selectPitchIndex(candidates, history, { seedMaterial: "job-7" }),
  );
});

test("history window keeps the 64 most recent distinct texts within the code-point bound", () => {
  const entries = Array.from(
    { length: 70 },
    (_, i) => `Start: Unique pitch number ${i} words ${"x".repeat(i)}.`,
  );
  const window = boundPitchHistory(entries);
  assert.equal(window.length, PITCH_HISTORY_WINDOW_ENTRIES);
  assert.deepEqual(window, entries.slice(0, PITCH_HISTORY_WINDOW_ENTRIES));
  const total = window.reduce((sum, text) => sum + [...text].length, 0);
  assert.ok(total <= PITCH_HISTORY_WORKING_SET_CODE_POINTS);
  const bigWindow = boundPitchHistory(Array.from({ length: 100 }, (_, i) => `${i}${"y".repeat(1999)}`));
  assert.ok(bigWindow.length <= PITCH_HISTORY_WINDOW_ENTRIES);
  assert.ok(
    bigWindow.reduce((sum, text) => sum + [...text].length, 0) <= PITCH_HISTORY_WORKING_SET_CODE_POINTS,
  );
});

test("history window deduplicates normalized text and ignores empty entries", () => {
  const list = [
    "Start: Same text.",
    "start:   same   text!",
    "",
    "   ",
    "Start: Other text.",
    "START: SAME TEXT.",
  ];
  const window = boundPitchHistory(list);
  assert.deepEqual(window, ["Start: Same text.", "Start: Other text."]);
  assert.equal(normalizeSelectionText("Start: Same text."), normalizeSelectionText("start:   same   text!"));
});

test("collectPitchHistory excludes the current campaign, includes the previous pitch, and orders by recency", () => {
  const CID = "tavola:campaign:c";
  const records = [
    { id: "tavola:campaign:a", openingPlan: "Start: Oldest plan.", updatedAt: "2027-01-01T00:00:00.000Z" },
    { id: "tavola:campaign:b", openingPlan: "", updatedAt: "2027-01-03T00:00:00.000Z" },
    { id: "tavola:campaign:c", openingPlan: "Start: Newest plan.", updatedAt: "2027-01-04T00:00:00.000Z" },
    { id: "tavola:campaign:d", openingPlan: "Start: Middle plan.", updatedAt: "2027-01-02T00:00:00.000Z" },
    { id: "tavola:campaign:e", openingPlan: "start: newest plan.", updatedAt: "2027-01-05T00:00:00.000Z" },
  ];
  const collect = (previousPitch) => collectPitchHistory({ records, currentCampaignId: CID, previousPitch });
  const history = collect("Start: Previous pitch text.");
  assert.equal(
    history.join("|"),
    "Start: Previous pitch text.|start: newest plan.|Start: Middle plan.|Start: Oldest plan.",
  );
  assert.equal(history.includes("Start: Newest plan."), false, "current campaign is excluded");
  assert.ok(
    history.every((text) => text.trim().length > 0),
    "empty plans are ignored",
  );
  assert.equal(collect(undefined).join("|"), "start: newest plan.|Start: Middle plan.|Start: Oldest plan.");
  const dup = collect("START: NEWEST PLAN.");
  const key = normalizeSelectionText("Start: Newest plan.");
  assert.equal(dup.filter((t) => normalizeSelectionText(t) === key).length, 1);
});

test("seed material uses the campaign id only when the campaign seed is null", () => {
  const id = "tavola:campaign:x";
  assert.equal(pitchSelectionSeedMaterial("job-1", { id, seed: null }), "job-1:tavola:campaign:x");
  assert.equal(pitchSelectionSeedMaterial("job-1", { id, seed: "0".repeat(32) }), "job-1");
});
