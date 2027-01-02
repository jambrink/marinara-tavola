import test from "node:test";
import assert from "node:assert/strict";
import { PITCH_SLATE_COUNT, parsePitchSlateResponse, renderPitch } from "../src/core/setup.ts";
import { CHILD_SAFETY_RULE, repairTurn } from "../src/core/prompt-shared.ts";
import {
  PITCH_HISTORY_WINDOW_ENTRIES,
  PITCH_HISTORY_WORKING_SET_CODE_POINTS,
  boundPitchHistory,
  collectPitchHistory,
  makePitchSelectionRng,
  normalizeSelectionText,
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
  return [
    candidate({
      start: "Alphaquay at dawn.",
      hook: "The alpha hook.",
      play: "The alpha play.",
      directions: ["Alpha one.", "Alpha two."],
    }),
    candidate({
      start: "Brackenmoor at dusk.",
      hook: "The bracken hook.",
      play: "The bracken play.",
      directions: ["Bracken one.", "Bracken two."],
    }),
    candidate({
      start: "Cinderfell at noon.",
      hook: "The cinder hook.",
      play: "The cinder play.",
      directions: ["Cinder one.", "Cinder two."],
    }),
    candidate({
      start: "Dunmarrow at midnight.",
      hook: "The dun hook.",
      play: "The dun play.",
      directions: ["Dun one.", "Dun two."],
    }),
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
  for (const [index, entry] of parsed.entries.entries()) {
    assert.deepEqual(entry.pitch, {
      start: entries[index].start,
      hook: entries[index].hook,
      play: entries[index].play,
      directions: entries[index].directions.slice(0, 3),
    });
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
  const wrongCount = parsePitchSlateResponse(slate([candidate(), candidate(), candidate()]));
  assert.equal(wrongCount.ok, false);
  assert.ok(wrongCount.errors.some((error) => error.code === "slate.count"));

  const tooMany = parsePitchSlateResponse(slate([...fourCandidates(), candidate()]));
  assert.equal(tooMany.ok, false);
  assert.ok(tooMany.errors.some((error) => error.code === "slate.count"));

  for (const value of [null, "text", 42, [candidate()]]) {
    const parsed = parsePitchSlateResponse(value);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some((error) => error.code === "slate.type"));
  }

  const extraKey = parsePitchSlateResponse({ ...slate(fourCandidates()), extra: true });
  assert.equal(extraKey.ok, false);
  assert.ok(extraKey.errors.some((error) => error.code === "slate.shape"));

  const singlePitch = parsePitchSlateResponse(candidate());
  assert.equal(singlePitch.ok, false, "a single-pitch reply is malformed, never a fallback");
  assert.ok(singlePitch.errors.some((error) => error.code === "slate.shape"));
  assert.ok(singlePitch.errors.some((error) => error.code === "slate.count"));
});

test("slate parsing fails the whole slate on one malformed entry with a prefixed path", () => {
  const entries = fourCandidates();
  entries[2] = candidate({ start: "" });
  const parsed = parsePitchSlateResponse(slate(entries));
  assert.equal(parsed.ok, false, "no partial slate is accepted");
  assert.ok(
    parsed.errors.some((error) => error.path === "pitches[2].start" && error.code === "pitch.required"),
  );

  const notObject = parsePitchSlateResponse(slate([candidate(), candidate(), 42, candidate()]));
  assert.equal(notObject.ok, false);
  assert.ok(notObject.errors.some((error) => error.path === "pitches[2]" && error.code === "pitch.type"));
});

test("wording similarity is normalized content-word 3-gram Jaccard", () => {
  const [alpha, bracken] = fourCandidates().map((entry) => renderPitch(entry));
  assert.equal(pitchWordingSimilarity(alpha, alpha), 1);
  assert.equal(pitchWordingSimilarity(alpha, bracken), 0);
  const noisy = alpha.replace(/\n/gu, " \n ").toUpperCase();
  assert.equal(pitchWordingSimilarity(alpha, noisy), 1, "normalization ignores case and whitespace");
});

test("an exact reused name is strongly penalized even when the wording differs", () => {
  const history = renderPitch(
    candidate({
      start: "Marrow & Sons chandlery at dawn.",
      hook: "The chandlery hook.",
      play: "The chandlery play.",
      directions: ["Chandler one.", "Chandler two."],
    }),
  );
  const reusedSurname = renderPitch(
    candidate({
      start: "A ragged clerk named Marrow waits.",
      hook: "A different hook entirely.",
      play: "A different play entirely.",
      directions: ["Different one.", "Different two."],
    }),
  );
  const fresh = renderPitch(fourCandidates()[2]);
  const reusedScore = pitchPairSimilarity(reusedSurname, history);
  const freshScore = pitchPairSimilarity(fresh, history);
  assert.ok(reusedScore > freshScore, "exact name overlap raises the pair score");
  assert.ok(pitchNameSimilarity(reusedSurname, history) > 0, "the reused surname overlaps");
  assert.ok(reusedScore >= 0.5, "name overlap carries half the pair score");

  // The strictly worst candidate never reaches the least-similar half.
  const candidates = [reusedSurname, ...fourCandidates().map((entry) => renderPitch(entry))];
  const selection = selectPitchIndex(candidates, [history], { seedMaterial: "job-1" });
  assert.equal(selection.method, "least_similar");
  assert.notEqual(selection.index, 0);
});

test("setup-supplied names including the player character are excluded from overlap", () => {
  const exclusions = setupNameExclusions({
    playerName: "Mira",
    chosenCharacterName: "Mira Sol",
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
  });
  for (const name of ["mira", "sol", "flooded", "city"]) {
    assert.ok(exclusions.includes(name), `setup name ${name} is excluded`);
  }
  const withPlayer = renderPitch(candidate({ start: "Mira walks the quay." }));
  const historyWithPlayer = renderPitch(candidate({ start: "Mira waits inland." }));
  assert.ok(
    pitchNameSimilarity(withPlayer, historyWithPlayer) > 0,
    "without exclusion the player name overlaps",
  );
  assert.equal(
    pitchNameSimilarity(withPlayer, historyWithPlayer, exclusions),
    0,
    "setup names never count as repeats",
  );
  const withoutExclude = pitchPairSimilarity(withPlayer, historyWithPlayer);
  const withExclude = pitchPairSimilarity(withPlayer, historyWithPlayer, exclusions);
  assert.ok(withExclude < withoutExclude, "excluding setup names lowers the pair score");
});

test("selection is deterministic per seed material and uniform with no history", () => {
  const candidates = fourCandidates().map((entry) => renderPitch(entry));
  const first = selectPitchIndex(candidates, [], { seedMaterial: "job-1" });
  const replay = selectPitchIndex(candidates, [], { seedMaterial: "job-1" });
  assert.deepEqual(replay, first, "the same job id replays the same draw");
  assert.equal(first.method, "uniform");
  assert.ok(first.index >= 0 && first.index < candidates.length);

  const seen = new Set();
  for (let index = 0; index < 40; index += 1) {
    seen.add(selectPitchIndex(candidates, [], { seedMaterial: `job-${index}` }).index);
  }
  assert.equal(seen.size, candidates.length, "uniform draws cover every candidate across job ids");

  const rngA = makePitchSelectionRng("job-1");
  const rngB = makePitchSelectionRng("job-1");
  const rngC = makePitchSelectionRng("job-2");
  assert.deepEqual([rngA(), rngA()], [rngB(), rngB()], "the stream is deterministic");
  assert.notEqual(makePitchSelectionRng("job-1")(), rngC());
});

test("selection takes the two least similar and chooses uniformly between them", () => {
  const candidates = fourCandidates().map((entry) => renderPitch(entry));
  const history = [candidates[0], candidates[1]];
  for (let index = 0; index < 20; index += 1) {
    const selection = selectPitchIndex(candidates, history, { seedMaterial: `job-${index}` });
    assert.equal(selection.method, "least_similar");
    assert.ok(
      selection.index === 2 || selection.index === 3,
      "only the two least similar candidates are selectable",
    );
  }
  const replay = selectPitchIndex(candidates, history, { seedMaterial: "job-7" });
  assert.deepEqual(selectPitchIndex(candidates, history, { seedMaterial: "job-7" }), replay);
});

test("history window keeps the 64 most recent distinct texts within the code-point bound", () => {
  const entries = Array.from(
    { length: 70 },
    (_, index) => `Start: Unique pitch number ${index} with distinct words ${"x".repeat(index)}.`,
  );
  const window = boundPitchHistory(entries);
  assert.equal(window.length, PITCH_HISTORY_WINDOW_ENTRIES);
  assert.deepEqual(
    window,
    entries.slice(0, PITCH_HISTORY_WINDOW_ENTRIES),
    "most recent first, oldest dropped",
  );

  const total = window.reduce((sum, text) => sum + [...text].length, 0);
  assert.ok(total <= PITCH_HISTORY_WORKING_SET_CODE_POINTS);

  const big = Array.from({ length: 100 }, (_, index) => `${index}${"y".repeat(1999)}`);
  const bigWindow = boundPitchHistory(big);
  assert.ok(bigWindow.length <= PITCH_HISTORY_WINDOW_ENTRIES);
  const bigTotal = bigWindow.reduce((sum, text) => sum + [...text].length, 0);
  assert.ok(
    bigTotal <= PITCH_HISTORY_WORKING_SET_CODE_POINTS,
    "working set stays within 128,000 code points",
  );
});

test("history window deduplicates normalized text and ignores empty entries", () => {
  const window = boundPitchHistory([
    "Start: Same text.",
    "start:   same   text!",
    "",
    "   ",
    "Start: Other text.",
    "START: SAME TEXT.",
  ]);
  assert.deepEqual(window, ["Start: Same text.", "Start: Other text."]);
  assert.equal(normalizeSelectionText("Start: Same text."), normalizeSelectionText("start:   same   text!"));
});

test("collectPitchHistory excludes the current campaign, includes the previous pitch, and orders by recency", () => {
  const records = [
    { id: "tavola:campaign:a", openingPlan: "Start: Oldest plan.", updatedAt: "2027-01-01T00:00:00.000Z" },
    { id: "tavola:campaign:b", openingPlan: "", updatedAt: "2027-01-03T00:00:00.000Z" },
    { id: "tavola:campaign:c", openingPlan: "Start: Newest plan.", updatedAt: "2027-01-04T00:00:00.000Z" },
    { id: "tavola:campaign:d", openingPlan: "Start: Middle plan.", updatedAt: "2027-01-02T00:00:00.000Z" },
    { id: "tavola:campaign:e", openingPlan: "start: newest plan.", updatedAt: "2027-01-05T00:00:00.000Z" },
  ];
  const history = collectPitchHistory({
    records,
    currentCampaignId: "tavola:campaign:c",
    previousPitch: "Start: Previous pitch text.",
  });
  assert.deepEqual(history, [
    "Start: Previous pitch text.",
    "start: newest plan.",
    "Start: Middle plan.",
    "Start: Oldest plan.",
  ]);
  assert.equal(history.includes("Start: Newest plan."), false, "current campaign is excluded");
  assert.equal(
    history.some((text) => text.trim().length === 0),
    false,
    "empty plans are ignored",
  );

  const withoutPrevious = collectPitchHistory({ records, currentCampaignId: "tavola:campaign:c" });
  assert.deepEqual(withoutPrevious, ["start: newest plan.", "Start: Middle plan.", "Start: Oldest plan."]);

  const duplicatePrevious = collectPitchHistory({
    records,
    currentCampaignId: "tavola:campaign:c",
    previousPitch: "START: NEWEST PLAN.",
  });
  assert.equal(
    duplicatePrevious.filter(
      (text) => normalizeSelectionText(text) === normalizeSelectionText("Start: Newest plan."),
    ).length,
    1,
    "previous pitch deduplicates against imports",
  );
});

test("seed material uses the campaign id only when the campaign seed is null", () => {
  assert.equal(
    pitchSelectionSeedMaterial("job-1", { id: "tavola:campaign:x", seed: null }),
    "job-1:tavola:campaign:x",
  );
  assert.equal(
    pitchSelectionSeedMaterial("job-1", { id: "tavola:campaign:x", seed: "0".repeat(32) }),
    "job-1",
  );
});

test("pitch repair packet keeps content near the end of a valid four-candidate slate", () => {
  const marker = "Late slate marker harbor.";
  const entries = fourCandidates().map((entry, index) => ({
    ...entry,
    start: `${entry.start} ${"a".repeat(420)}`,
    hook: `${entry.hook} ${"b".repeat(420)}`,
    play: index === 3 ? `${marker} ${"c".repeat(420)}` : `${entry.play} ${"c".repeat(420)}`,
  }));
  const slateJson = JSON.stringify(slate(entries));
  // The slate is valid: every part stays within the existing per-pitch limits.
  const parsed = parsePitchSlateResponse(JSON.parse(slateJson));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? null : parsed.errors));
  // The last candidate's text sits beyond the old 2,000-unit single-pitch
  // bound, and the whole valid slate fits the raised pitch repair bound.
  assert.ok(slateJson.indexOf(marker) > 2000, "late marker sits beyond the old bound");
  assert.ok(slateJson.length <= 9000, "valid slate fits the raised bound");
  const message = repairTurn("pitch", slateJson, [
    { path: "pitches[3].start", code: "pitch.required", message: "This pitch part must not be empty." },
  ]);
  assert.ok(message.content.includes(marker), "late slate content survives into the repair message");
  assert.ok(message.content.includes(slateJson), "the whole valid slate survives into the repair message");
  assert.equal(message.content.endsWith(CHILD_SAFETY_RULE), true);
});
