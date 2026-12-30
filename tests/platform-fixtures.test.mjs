import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { validateBackupEnvelope } from "../src/core/backup.ts";
import {
  BACKUP_SOURCE_PITCH,
  BACKUP_SOURCE_SAVE_POINT,
  BACKUP_SOURCE_TRAITS,
  PITCH_HISTORY_FIXTURE_PITCH,
  buildBackupSourceFixture,
  buildFiniteLinesFixture,
  buildPitchHistoryFixture,
  buildStoryLayoutFixture,
} from "../scripts/platform/flows/fixtures.mjs";

const sha256 = (message) => createHash("sha256").update(message, "utf8").digest("hex");

const BUILDERS = [
  ["pitch-history", buildPitchHistoryFixture],
  ["backup-source", buildBackupSourceFixture],
  ["story-layout", buildStoryLayoutFixture],
  ["finite-lines", buildFiniteLinesFixture],
];

test("every fixture envelope passes validateBackupEnvelope", () => {
  for (const [name, build] of BUILDERS) {
    const { envelope } = build();
    const check = validateBackupEnvelope(envelope, { sha256 });
    assert.equal(check.ok, true, `${name} envelope valid: ${JSON.stringify(check.errors ?? null)}`);
  }
});

test("fixture builders are deterministic across calls", () => {
  for (const [name, build] of BUILDERS) {
    const first = build();
    const second = build();
    assert.equal(
      JSON.stringify(first.envelope),
      JSON.stringify(second.envelope),
      `${name} builds byte-identical envelopes`,
    );
  }
});

test("pitch-history fixture carries one opening-marked pitch history row", () => {
  const { envelope } = buildPitchHistoryFixture();
  assert.equal(envelope.campaign.openingPlan, PITCH_HISTORY_FIXTURE_PITCH);
  assert.equal(envelope.campaign.pitchHistory.length, 1);
  const entry = envelope.campaign.pitchHistory[0];
  assert.equal(entry.pitch, PITCH_HISTORY_FIXTURE_PITCH, "pitch equals the opening plan (opening marker)");
  assert.equal(entry.notes, "", "empty notes render as First pitch");
  assert.equal(entry.model.modelName, "tavola-scripted");
  assert.ok(entry.model.rawOutputs.length > 0, "raw output stored");
  // Long prose gives the story scroller a real scroll range.
  for (const turn of envelope.turns) {
    assert.ok(turn.response.prose.length > 500, "turn prose is long enough to scroll");
  }
});

test("backup-source fixture carries the pinned export properties", () => {
  const { envelope } = buildBackupSourceFixture();
  assert.equal(envelope.campaign.openingPlan, BACKUP_SOURCE_PITCH);
  assert.deepEqual(envelope.campaign.traits, BACKUP_SOURCE_TRAITS);
  assert.equal(envelope.campaign.storeRawModelOutput, true);
  assert.equal(envelope.turns.length, 4, "four turns for the node-count assertion");
  assert.equal(envelope.progress.nodes.length, 4);
  assert.equal(envelope.turns.length, envelope.progress.nodes.length);
  for (const turn of envelope.turns) {
    assert.ok(turn.stateAfter.time, "world time in every snapshot");
    assert.ok(Number.isInteger(turn.stateAfter.time.day));
    assert.equal(typeof turn.stateAfter.time.part, "string");
  }
  assert.ok(
    envelope.turns.some((turn) => turn.planCall?.status === "created"),
    "opening plan call kept",
  );
  for (const turn of envelope.turns) {
    assert.ok(
      typeof turn.model.promptCharacters !== "number" || turn.model.promptCharacters > 0,
      "prompt metrics positive",
    );
  }
  assert.ok(
    envelope.turns.some((turn) => turn.model.rawOutputs.length > 0),
    "raw output kept",
  );
  // The save point sits at the head turn so the import remap assertion is real.
  assert.equal(envelope.campaign.savePoints.length, 1);
  assert.equal(envelope.campaign.savePoints[0].id, BACKUP_SOURCE_SAVE_POINT.id);
  assert.equal(envelope.campaign.savePoints[0].turnId, envelope.progress.headTurnId);
  // The Main line is active and names the head as its tip.
  assert.equal(envelope.progress.lines.length, 1);
  assert.equal(envelope.progress.lines[0].name, "Main line");
  assert.equal(envelope.progress.activeLineId, envelope.progress.lines[0].id);
  assert.equal(envelope.progress.lines[0].tipTurnId, envelope.progress.headTurnId);
});

test("story-layout fixture carries distinct clock parts and locations", () => {
  const { envelope } = buildStoryLayoutFixture();
  const parts = new Set(envelope.turns.map((turn) => turn.stateAfter.time.part));
  assert.ok(parts.size >= 2, `distinct hour parts for the look-turn follow proof: ${[...parts]}`);
  const locations = new Set(envelope.turns.map((turn) => turn.stateAfter.scene?.location));
  assert.ok(locations.size >= 2, "distinct locations render scene headings");
  const head = envelope.turns[envelope.turns.length - 1];
  assert.ok(head.response.suggestions.length > 0, "head turn carries Ideas suggestions");
});

test("finite-lines fixture ends chapter 1 on the aftermath turn with a chapter card", () => {
  const { envelope } = buildFiniteLinesFixture();
  const turns = envelope.turns;
  assert.equal(turns.length, 5);
  // The Records close defers the chapter end...
  assert.equal(turns[2].chapterEnd, null);
  assert.equal(turns[2].stateAfter.plan.pendingChapterEnd, "thread:1");
  // ...and the aftermath direction ends chapter 1 with its card.
  assert.equal(turns[3].chapterEnd, 1);
  assert.deepEqual(turns[3].direction, { kind: "aftermath" });
  const card = turns[3].chapterCard;
  assert.ok(card, "chapter card present");
  assert.equal(card.chapter, 1);
  assert.equal(card.story, 1);
  assert.equal(card.storyChapter, 1);
  assert.equal(card.storyEnd, false);
  assert.ok(card.recaps.length > 0);
  // Plan chapters advance across the chapter boundary.
  assert.deepEqual(
    turns.map((turn) => turn.stateAfter.plan.chapter),
    [1, 1, 1, 2, 2],
  );
  // Only the chapter-end turn carries a card.
  assert.deepEqual(
    turns.map((turn) => turn.chapterCard !== null),
    [false, false, false, true, false],
  );
  // The Main line forks at the opening turn and tips at the head.
  assert.equal(envelope.progress.lines.length, 1);
  assert.equal(envelope.progress.lines[0].forkTurnId, turns[0].id);
  assert.equal(envelope.progress.lines[0].tipTurnId, envelope.progress.headTurnId);
  assert.equal(envelope.progress.headTurnId, turns[4].id);
});
