import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { TURN_ANNOTATION_LIMITS } from "../src/core/limits.ts";
import {
  bookmarkMatchesDesired,
  mergeTurnBookmark,
  mergeTurnFeedback,
  mergeTurnSpeaker,
  validateTurnAnnotations,
} from "../src/core/annotations.ts";
import {
  PROGRESS_LIMITS,
  isTurnOnChain,
  linesAfterCommittedTurn,
  normalizeProgressLineName,
  planExplicitHeadMoveLine,
  planNamedLineCreate,
  readProgress,
  validateProgressDocument,
} from "../src/core/progress.ts";
import { isValidLineId } from "../src/core/ids.ts";
import {
  CHECK_TIER_TABLE,
  isInstantOffer,
  validateCheckOffer,
  validatePendingCheck,
} from "../src/core/check.ts";
import { offerForCheckTier, validateCheckDecision } from "../src/core/decision.ts";
import {
  bookmarkFlagFor,
  bookmarkFlagMapFromTurns,
  branchActionAvailability,
  branchExplainText,
  branchLaterTurnCount,
  lineSwitchAvailability,
  normalizeBranchNameInput,
  otherLinesForRail,
  turnsUpToPage,
} from "../src/client/reader/lines.ts";
import { parseLinesResponse, parseTurnBookmarkResponse } from "../src/client/api.ts";
import { PLAY_STYLES } from "../src/client/play-styles.ts";

const NOW = "2026-12-26T12:00:00.000Z";
const LATER = "2026-12-26T12:05:00.000Z";

const turnId = (n) => `tavola:turn:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const lineId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function nodeAt(index, parentId, kind = "act") {
  return {
    turnId: turnId(index),
    parentId,
    kind,
    requestId: `req-${String(index).padStart(12, "0")}`,
    requestHash: "a".repeat(64),
    versionKey: "0123456789abcdef0123456789abcdef",
    storyPoint: index,
    recap: `Recap ${index}`,
    createdAt: NOW,
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    offeredCheckId: null,
    revealedCheckId: null,
    chapterEnd: null,
  };
}

// Chain 1-2-3-4-5 and a branch 2-6-7.
function baseProgress(overrides = {}) {
  return {
    schemaVersion: SAVE_VERSION,
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    headTurnId: turnId(5),
    nodes: [
      nodeAt(1, null, "opening"),
      nodeAt(2, turnId(1)),
      nodeAt(3, turnId(2)),
      nodeAt(4, turnId(3)),
      nodeAt(5, turnId(4)),
      nodeAt(6, turnId(2)),
      nodeAt(7, turnId(6)),
    ],
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [],
    activeLineId: null,
    ...overrides,
  };
}

function bookmarkOf(revision = 1, markedAt = NOW) {
  return { revision, markedAt };
}

function speakerOf() {
  return {
    status: "ready",
    quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
    failureCode: null,
    updatedAt: NOW,
  };
}

function feedbackOf(revision = 3) {
  return { rating: "up", note: "Keep this.", feedbackRevision: revision };
}

test("bookmark annotation schema validates shape, bounds, and deep-copies parts", () => {
  const input = [
    { turnId: turnId(1), bookmark: bookmarkOf(1) },
    { turnId: turnId(2), feedback: feedbackOf(), bookmark: bookmarkOf(4) },
    { turnId: turnId(3), speaker: speakerOf(), bookmark: bookmarkOf(2) },
    {
      turnId: turnId(4),
      feedback: feedbackOf(5),
      speaker: speakerOf(),
      bookmark: bookmarkOf(9, LATER),
    },
  ];
  const result = validateTurnAnnotations(input, 4, "turnAnnotations");
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.value, input);
  assert.notEqual(result.value[0].bookmark, input[0].bookmark);
  result.value[3].bookmark.revision = 99;
  assert.equal(input[3].bookmark.revision, 9);

  for (const bad of [
    { turnId: turnId(1), bookmark: { revision: 0, markedAt: NOW } },
    { turnId: turnId(1), bookmark: { revision: -1, markedAt: NOW } },
    { turnId: turnId(1), bookmark: { revision: 1.5, markedAt: NOW } },
    { turnId: turnId(1), bookmark: { revision: 1, markedAt: "not-a-date" } },
    { turnId: turnId(1), bookmark: { revision: 1 } },
    { turnId: turnId(1), bookmark: { revision: 1, markedAt: NOW, extra: true } },
    { turnId: turnId(1), bookmark: null },
    { turnId: turnId(1), bookmark: {} },
  ]) {
    const r = validateTurnAnnotations([bad], 1, "turnAnnotations");
    assert.equal(r.ok, false, JSON.stringify(bad));
  }

  // Bookmark-only record still satisfies the non-empty part rule; empty wrapper fails.
  assert.equal(validateTurnAnnotations([{ turnId: turnId(1) }], 1, "turnAnnotations").ok, false);
  const many = [];
  for (let i = 1; i <= 3000; i += 1) many.push({ turnId: turnId(i), bookmark: bookmarkOf(1) });
  const sizeResult = validateTurnAnnotations(many, many.length, "turnAnnotations");
  assert.equal(sizeResult.ok, false);
  assert.ok(
    sizeResult.errors.some((e) => e.code === "turnAnnotations.too_large"),
    JSON.stringify(sizeResult.errors.map((e) => e.code)),
  );
  assert.ok(TURN_ANNOTATION_LIMITS.charactersMax > 0);
});

test("three-part annotation merges preserve every sibling part and drop empty wrappers", () => {
  const start = [
    {
      turnId: turnId(1),
      feedback: feedbackOf(7),
      speaker: speakerOf(),
      bookmark: bookmarkOf(4),
    },
    { turnId: turnId(2), feedback: feedbackOf(1) },
  ];

  // Bookmark writes keep feedback (and its revision) and speaker untouched.
  const bCleared = mergeTurnBookmark(start, turnId(1), null);
  assert.equal(bCleared[0].bookmark, undefined);
  assert.deepEqual(bCleared[0].feedback, start[0].feedback);
  assert.equal(bCleared[0].feedback.feedbackRevision, 7);
  assert.deepEqual(bCleared[0].speaker, start[0].speaker);

  const bAddedOnTwo = mergeTurnBookmark(start, turnId(2), bookmarkOf(2));
  assert.equal(bAddedOnTwo[1].bookmark.revision, 2);
  assert.deepEqual(bAddedOnTwo[1].feedback, start[1].feedback);
  const bRemovedFromOnly = mergeTurnBookmark(bAddedOnTwo, turnId(2), null);
  assert.deepEqual(
    bRemovedFromOnly,
    start,
    "wrapper survives because feedback remains; removing it last drops it",
  );

  const onlyBookmark = mergeTurnBookmark([], turnId(3), bookmarkOf(1));
  const removedLast = mergeTurnBookmark(onlyBookmark, turnId(3), null);
  assert.deepEqual(removedLast, [], "removing the sole bookmark drops the wrapper");

  // Feedback clear keeps bookmark and speaker.
  const fbCleared = mergeTurnFeedback(start, turnId(1), null);
  assert.equal(fbCleared[0].feedback, undefined);
  assert.deepEqual(fbCleared[0].bookmark, bookmarkOf(4));
  assert.deepEqual(fbCleared[0].speaker, speakerOf());
  const fbOnlyBookmarkLeft = mergeTurnFeedback(
    [{ turnId: turnId(1), feedback: feedbackOf(), bookmark: bookmarkOf(2) }],
    turnId(1),
    null,
  );
  assert.deepEqual(fbOnlyBookmarkLeft, [{ turnId: turnId(1), bookmark: bookmarkOf(2) }]);

  // Speaker merge keeps bookmark and feedback.
  const spCleared = mergeTurnSpeaker(start, turnId(1), null);
  assert.equal(spCleared[0].speaker, undefined);
  assert.deepEqual(spCleared[0].bookmark, bookmarkOf(4));
  assert.deepEqual(spCleared[0].feedback, feedbackOf(7));
  const spOnlyBookmarkLeft = mergeTurnSpeaker(
    [{ turnId: turnId(1), speaker: speakerOf(), bookmark: bookmarkOf(3) }],
    turnId(1),
    null,
  );
  assert.deepEqual(spOnlyBookmarkLeft, [{ turnId: turnId(1), bookmark: bookmarkOf(3) }]);

  assert.equal(bookmarkMatchesDesired(null, false), true);
  assert.equal(bookmarkMatchesDesired(null, true), false);
  assert.equal(bookmarkMatchesDesired(bookmarkOf(), true), true);
  assert.equal(bookmarkMatchesDesired(bookmarkOf(), false), false);

  assert.equal(isValidLineId(lineId(1)), true);
  assert.equal(isValidLineId(turnId(1)), false);
});

test("Progress schema 16 requires valid bounded lines and activeLineId and refuses save 15 without migration", () => {
  const l1 = { id: lineId(1), name: "Main line", forkTurnId: turnId(1), tipTurnId: turnId(5) };
  const l2 = { id: lineId(2), name: "Side branch", forkTurnId: turnId(2), tipTurnId: turnId(7) };
  const ok = validateProgressDocument(baseProgress({ lines: [l1, l2], activeLineId: l2.id }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.value.lines, [l1, l2]);
  assert.notEqual(ok.value.lines[0], l1);

  assert.equal(validateProgressDocument(baseProgress({ lines: [], activeLineId: null })).ok, true);

  const missingLines = baseProgress();
  delete missingLines.lines;
  assert.equal(validateProgressDocument(missingLines).ok, false);
  const missingActive = baseProgress();
  delete missingActive.activeLineId;
  assert.equal(validateProgressDocument(missingActive).ok, false);

  assert.equal(validateProgressDocument(baseProgress({ lines: null })).ok, false);
  assert.equal(
    validateProgressDocument(
      baseProgress({
        lines: Array.from({ length: PROGRESS_LIMITS.linesMax + 1 }, (_, i) => ({
          id: lineId(i + 1),
          name: `L${i + 1}`,
          forkTurnId: turnId(1),
          tipTurnId: turnId(5),
        })),
      }),
    ).ok,
    false,
  );

  for (const badLine of [
    { id: "not-uuid", name: "Bad", forkTurnId: turnId(1), tipTurnId: turnId(2) },
    { id: lineId(1), name: "", forkTurnId: turnId(1), tipTurnId: turnId(2) },
    { id: lineId(1), name: "   ", forkTurnId: turnId(1), tipTurnId: turnId(2) },
    { id: lineId(1), name: "é".repeat(81), forkTurnId: turnId(1), tipTurnId: turnId(2) },
    { id: lineId(1), name: "Bad", forkTurnId: turnId(99), tipTurnId: turnId(2) },
    { id: lineId(1), name: "Bad", forkTurnId: turnId(1), tipTurnId: turnId(99) },
    // Fork on the main chain is NOT on branch tip 7's ancestor chain (7 -> 6 -> 2 -> 1).
    { id: lineId(1), name: "Cross", forkTurnId: turnId(4), tipTurnId: turnId(7) },
  ]) {
    assert.equal(
      validateProgressDocument(baseProgress({ lines: [badLine] })).ok,
      false,
      JSON.stringify(badLine),
    );
  }

  // Duplicate line ids refused.
  assert.equal(
    validateProgressDocument(
      baseProgress({
        lines: [
          { id: lineId(1), name: "One", forkTurnId: turnId(1), tipTurnId: turnId(2) },
          { id: lineId(1), name: "Two", forkTurnId: turnId(1), tipTurnId: turnId(3) },
        ],
      }),
    ).ok,
    false,
  );
  // Unknown activeLineId refused.
  assert.equal(validateProgressDocument(baseProgress({ lines: [l1], activeLineId: lineId(9) })).ok, false);

  // 80 code points including astral characters pass; 81 fail.
  const eighty = "a".repeat(79) + "🌟";
  assert.equal(normalizeProgressLineName(eighty, "Fallback"), eighty);
  assert.equal(normalizeProgressLineName(eighty + "b", "Fallback"), null);
  assert.equal(normalizeProgressLineName("  Trimmed name  ", "Fallback"), "Trimmed name");
  assert.equal(normalizeProgressLineName("   ", "Fallback"), "Fallback");
  assert.equal(normalizeProgressLineName(undefined, "Fallback"), "Fallback");
  assert.equal(normalizeProgressLineName(42, "Fallback"), null);

  const oldProgress = { ...baseProgress(), schemaVersion: 15 };
  const oldRead = readProgress(oldProgress);
  assert.equal(oldRead.ok, false);
  assert.equal(oldRead.kind, "older");
  assert.equal(oldRead.schemaVersion, 15);
});

test("Progress accepts an optional bounded opening failure and refuses malformed records", () => {
  const failure = {
    code: "interrupted",
    message: "The opening was interrupted before publication.",
    at: NOW,
  };
  const ok = validateProgressDocument(baseProgress({ openingFailure: failure }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.value.openingFailure, failure);
  const none = validateProgressDocument(baseProgress());
  assert.equal(none.ok, true);
  assert.equal("openingFailure" in none.value, false);
  for (const bad of [
    "text",
    { ...failure, code: "" },
    { ...failure, code: "c".repeat(81) },
    { ...failure, message: "   " },
    { ...failure, message: "m".repeat(301) },
    { ...failure, at: "not a time" },
    { ...failure, extra: true },
  ]) {
    assert.equal(
      validateProgressDocument(baseProgress({ openingFailure: bad })).ok,
      false,
      JSON.stringify(bad),
    );
  }
});

test("pure line plans reuse tips, create fork=tip targets, respect cap, and never rewrite tips backward", () => {
  const l1 = { id: lineId(1), name: "Main line", forkTurnId: turnId(1), tipTurnId: turnId(5) };
  let nextId = 100;
  const createLineId = () => lineId((nextId += 1));

  // Move to non-tip turn 3 creates {fork=tip=3} and does not touch l1's later tip 5.
  const p1 = planExplicitHeadMoveLine({
    lines: [l1],
    activeLineId: l1.id,
    targetTurnId: turnId(3),
    targetStoryPoint: 3,
    createLineId,
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.created, true);
  assert.equal(p1.lines.length, 2);
  assert.deepEqual(p1.lines[0], l1, "existing line tip not rewritten backward");
  assert.equal(p1.lines[1].forkTurnId, turnId(3));
  assert.equal(p1.lines[1].tipTurnId, turnId(3));
  assert.equal(p1.activeLineId, p1.lines[1].id);

  // Moving to l1's tip (5) reuses l1 without creating a line or changing tips.
  const p2 = planExplicitHeadMoveLine({
    lines: p1.lines,
    activeLineId: p1.activeLineId,
    targetTurnId: turnId(5),
    targetStoryPoint: 5,
    createLineId,
  });
  assert.equal(p2.ok, true);
  assert.equal(p2.created, false);
  assert.equal(p2.lines.length, 2);
  assert.equal(p2.activeLineId, l1.id);
  assert.deepEqual(p2.lines, p1.lines);

  // Shared tip preference: active line with matching tip wins.
  const shared = { id: lineId(50), name: "Shared tip", forkTurnId: turnId(1), tipTurnId: turnId(5) };
  const pShared = planExplicitHeadMoveLine({
    lines: [l1, shared],
    activeLineId: shared.id,
    targetTurnId: turnId(5),
    targetStoryPoint: 5,
    createLineId,
  });
  assert.equal(pShared.lineId, shared.id);
  assert.equal(pShared.changed, false);

  // Cap: 32 lines refuse creating a non-tip line, but reuse and named selection rules still apply.
  const full = Array.from({ length: 32 }, (_, i) => ({
    id: lineId(i + 1),
    name: `Line ${i + 1}`,
    forkTurnId: turnId(1),
    tipTurnId: turnId((i % 5) + 1),
  }));
  // Make line 0 tip target turnId(5) not exist? All full tips are 1..5; use a non-tip target turnId(6) (indexed branch node).
  const capNonTip = planExplicitHeadMoveLine({
    lines: full,
    activeLineId: full[0].id,
    targetTurnId: turnId(6),
    targetStoryPoint: 6,
    createLineId,
  });
  assert.deepEqual(capNonTip, { ok: false, reason: "lines_full" });
  const capReuse = planExplicitHeadMoveLine({
    lines: full,
    activeLineId: full[1].id,
    targetTurnId: full[4].tipTurnId,
    targetStoryPoint: 5,
    createLineId,
  });
  assert.equal(capReuse.ok, true);
  assert.equal(capReuse.created, false);

  const namedAtCap = planNamedLineCreate({
    lines: full,
    name: "Overflow",
    fromTurnId: turnId(2),
    createLineId,
  });
  assert.deepEqual(namedAtCap, { ok: false, reason: "lines_full" });

  const namedShared = planNamedLineCreate({
    lines: [l1],
    name: "Named second line",
    fromTurnId: turnId(5),
    createLineId,
  });
  assert.equal(namedShared.ok, true);
  assert.equal(namedShared.line.forkTurnId, turnId(5));
  assert.equal(namedShared.line.tipTurnId, turnId(5));
  assert.notEqual(namedShared.line.id, l1.id, "shared tip still creates a distinct named line");
});

test("committed Turn tip advancement moves only the active line tip and keeps fork on chain", () => {
  const lMain = { id: lineId(1), name: "Main line", forkTurnId: turnId(1), tipTurnId: turnId(5) };
  const lSide = { id: lineId(2), name: "Side", forkTurnId: turnId(2), tipTurnId: turnId(7) };
  const nodes = baseProgress().nodes;

  // Head did not move (guard mismatch): no tip moves.
  const noHead = linesAfterCommittedTurn({
    lines: [lMain, lSide],
    activeLineId: lMain.id,
    nodes,
    turnId: turnId(8),
    guardHeadTurnId: turnId(5),
    headMoved: false,
    createLineId: () => lineId(99),
  });
  const originalLines = [lMain, lSide];
  const noHeadMoved = linesAfterCommittedTurn({
    lines: originalLines,
    activeLineId: lMain.id,
    nodes,
    turnId: turnId(8),
    guardHeadTurnId: turnId(5),
    headMoved: false,
    createLineId: () => lineId(99),
  });
  assert.equal(noHeadMoved.lines, originalLines, "no head move returns unchanged line list reference");
  assert.equal(noHead.activeLineId, lMain.id);
  assert.deepEqual(noHead.lines, [lMain, lSide]);

  // Head moved to a new committed child turn 8 of 5: only Main tip advances.
  const child8 = [...nodes, nodeAt(8, turnId(5))];
  const moved = linesAfterCommittedTurn({
    lines: [lMain, lSide],
    activeLineId: lMain.id,
    nodes: child8,
    turnId: turnId(8),
    guardHeadTurnId: turnId(5),
    headMoved: true,
    createLineId: () => lineId(99),
  });
  assert.equal(moved.lines[0].tipTurnId, turnId(8));
  assert.equal(moved.lines[0].forkTurnId, turnId(1));
  assert.deepEqual(moved.lines[1], lSide, "inactive healthy line tip never moves");

  // Regeneration replacing fork tip 2 with sibling branch node 6: fork stays on new tip chain.
  const lForkAt2 = { id: lineId(3), name: "Fork at 2", forkTurnId: turnId(2), tipTurnId: turnId(2) };
  const regenFork = linesAfterCommittedTurn({
    lines: [lForkAt2],
    activeLineId: lForkAt2.id,
    nodes,
    turnId: turnId(6),
    guardHeadTurnId: turnId(1),
    headMoved: true,
    createLineId: () => lineId(99),
  });
  assert.equal(regenFork.lines[0].tipTurnId, turnId(6));
  assert.equal(
    isTurnOnChain(nodes, regenFork.lines[0].forkTurnId, regenFork.lines[0].tipTurnId),
    true,
    "forkTurnId remains on the regenerated tip chain",
  );

  // Opening commit with no lines yet creates Main line in the same Progress value.
  const openNode = nodeAt(1, null, "opening");
  const mainCreated = linesAfterCommittedTurn({
    lines: [],
    activeLineId: null,
    nodes: [openNode],
    turnId: turnId(1),
    guardHeadTurnId: null,
    headMoved: true,
    createLineId: () => lineId(42),
  });
  assert.equal(mainCreated.lines.length, 1);
  assert.equal(mainCreated.lines[0].name, "Main line");
  assert.equal(mainCreated.lines[0].forkTurnId, turnId(1));
  assert.equal(mainCreated.lines[0].tipTurnId, turnId(1));
  assert.equal(mainCreated.activeLineId, lineId(42));
});

test("base-tier check rules hold in both edge directions across decision, offer, and pending validation", () => {
  const cases = [
    { baseTier: "routine", edge: null, wantTier: "routine", wantInstant: true },
    { baseTier: "easy", edge: null, wantTier: "easy", wantInstant: true },
    { baseTier: "risky", edge: null, wantTier: "risky", wantInstant: false },
    { baseTier: "hard", edge: null, wantTier: "hard", wantInstant: false },
    { baseTier: "desperate", edge: null, wantTier: "desperate", wantInstant: false },
    { baseTier: "easy", edge: { label: "brawling", kind: "weakness" }, wantTier: "risky", wantInstant: true },
    {
      baseTier: "routine",
      edge: { label: "brawling", kind: "weakness" },
      wantTier: "easy",
      wantInstant: true,
    },
    { baseTier: "risky", edge: { label: "charm", kind: "strength" }, wantTier: "easy", wantInstant: false },
    { baseTier: "hard", edge: { label: "charm", kind: "strength" }, wantTier: "risky", wantInstant: false },
  ];
  for (const row of cases) {
    const offer = offerForCheckTier({
      baseTier: row.baseTier,
      edge: row.edge,
      stake: "Cross the bridge",
      onMiss: "Swept back",
      backOff: "allowed",
      onBackOff: "Leave the horse behind.",
    });
    assert.equal(offer.successAt, CHECK_TIER_TABLE[row.wantTier].successAt, "target uses shifted tier");
    assert.equal(isInstantOffer(offer), row.wantInstant);
    assert.equal(validateCheckOffer(offer).ok, true, JSON.stringify(validateCheckOffer(offer).errors));
    if (row.wantInstant) {
      assert.equal(offer.backOff, "allowed");
      assert.equal("onBackOff" in offer, false);
    } else {
      assert.equal(offer.backOff, "allowed");
      assert.equal(offer.onBackOff, "Leave the horse behind.");
    }
  }

  // Forced Roll-only on paused base stays forced after easing; forced input on instant base becomes allowed.
  const pausedForced = offerForCheckTier({
    baseTier: "risky",
    edge: { label: "charm", kind: "strength" },
    stake: "S",
    onMiss: "M",
    backOff: "none",
    onBackOff: "Cost",
  });
  assert.equal(pausedForced.backOff, "none");
  assert.equal(pausedForced.successAt, CHECK_TIER_TABLE.easy.successAt);
  assert.equal(validateCheckOffer(pausedForced).ok, true);
  // A stored instant-base offer cannot carry backOff none or a cost.
  const badInstantOffer = {
    ...offerForCheckTier({
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      stake: "S",
      onMiss: "M",
    }),
    backOff: "none",
  };
  assert.equal(validateCheckOffer(badInstantOffer).ok, false);
  const instantWithCost = {
    ...offerForCheckTier({
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      stake: "S",
      onMiss: "M",
    }),
    onBackOff: "Cost",
  };
  assert.equal(validateCheckOffer(instantWithCost).ok, false);

  // validateCheckDecision matches base-tier flow and edge shift together.
  const traits = { strengths: ["charm"], weakness: "brawling" };
  const pausedDecision = validateCheckDecision(
    {
      check: {
        tier: "risky",
        stake: "S",
        onMiss: "M",
        edge: "charm",
        backOff: "allowed",
        onBackOff: "Horse",
      },
    },
    { traits, actionKind: "do" },
  );
  assert.equal(pausedDecision.status, "check");
  assert.equal(isInstantOffer(pausedDecision.offer), false);
  assert.equal(pausedDecision.offer.successAt, CHECK_TIER_TABLE.easy.successAt);
  assert.equal(pausedDecision.offer.onBackOff, "Horse");

  const instantDecision = validateCheckDecision(
    { check: { tier: "easy", stake: "S", onMiss: "M", edge: "brawling", backOff: "none" } },
    { traits, actionKind: "do" },
  );
  assert.equal(instantDecision.status, "check");
  assert.equal(isInstantOffer(instantDecision.offer), true);
  assert.equal(instantDecision.offer.successAt, CHECK_TIER_TABLE.risky.successAt);
  assert.equal(instantDecision.offer.backOff, "allowed");
});

test("client line, branch, and bookmark pure helpers derive from real data and enforce bounds", () => {
  assert.deepEqual(normalizeBranchNameInput("  My branch  ", "Fallback"), { ok: true, name: "My branch" });
  assert.deepEqual(normalizeBranchNameInput("   ", "Fallback"), { ok: true, name: "Fallback" });
  assert.equal(normalizeBranchNameInput("x".repeat(81), "Fallback").ok, false);

  const availIdle = branchActionAvailability({
    fromTurnLoaded: true,
    turnJobActive: false,
    sending: false,
    resolutionJobActive: false,
    actionBusy: false,
    lineCount: 2,
  });
  assert.equal(availIdle.canRun, true);
  const availCap = branchActionAvailability({
    fromTurnLoaded: true,
    turnJobActive: false,
    sending: false,
    resolutionJobActive: false,
    actionBusy: false,
    lineCount: 32,
  });
  assert.equal(availCap.canRun, false);
  assert.equal(availCap.atCap, true);
  assert.match(availCap.reason, /32 lines/);
  assert.match(availCap.reason, /still read and switch/);
  const availBusy = branchActionAvailability({
    fromTurnLoaded: true,
    turnJobActive: true,
    sending: false,
    resolutionJobActive: false,
    actionBusy: false,
    lineCount: 1,
  });
  assert.equal(availBusy.canRun, false);
  assert.match(availBusy.reason, /turn in progress/);

  assert.equal(
    lineSwitchAvailability({
      isCurrent: true,
      turnJobActive: true,
      sending: false,
      resolutionJobActive: false,
      actionBusy: false,
    }).canSelect,
    true,
    "current row stays usable to return to live view",
  );
  assert.equal(
    lineSwitchAvailability({
      isCurrent: false,
      turnJobActive: true,
      sending: false,
      resolutionJobActive: false,
      actionBusy: false,
    }).canSelect,
    false,
  );

  const readerTurn = (id, chapter, book = false) => ({
    id,
    parentId: null,
    kind: "act",
    storyPoint: 1,
    createdAt: NOW,
    action: null,
    prose: "P",
    recap: "R",
    check: null,
    roll: null,
    backOff: null,
    chapterEnd: null,
    chapterCard: null,
    scene: { location: "Dock", presentIds: [], time: { day: 1, part: "morning" } },
    story: { number: 1, chapter, chapters: 3, ended: false },
    hereNow: { people: [], quests: [], learned: [], carrying: [] },
    introductions: [],
    speakerLabels: [],
    bookmarked: book,
    bookmarkRevision: book ? 2 : null,
  });
  const turns = [readerTurn("t1", 1, true), readerTurn("t2", 1), readerTurn("t3", 2)];
  const bmMap = bookmarkFlagMapFromTurns(turns);
  assert.deepEqual(bookmarkFlagFor(bmMap, "t1"), { marked: true, revision: 2 });
  assert.deepEqual(bookmarkFlagFor(bmMap, "missing"), { marked: false, revision: null });

  const summaries = [
    {
      id: "l1",
      name: "Main",
      forkTurnId: "t1",
      tipTurnId: "t3",
      fork: null,
      tip: {
        turnId: "t3",
        storyPoint: 3,
        kind: "act",
        recap: "R",
        location: "Stair",
        time: { day: 1, part: "evening" },
        story: 1,
        storyChapter: 2,
      },
    },
    {
      id: "l2",
      name: "Chapter one branch",
      forkTurnId: "t1",
      tipTurnId: "t1",
      fork: null,
      tip: {
        turnId: "t1",
        storyPoint: 1,
        kind: "act",
        recap: "R",
        location: "Dock",
        time: { day: 1, part: "morning" },
        story: 1,
        storyChapter: 1,
      },
    },
  ];
  const others = otherLinesForRail(summaries, "l1", "1:2", turns);
  assert.deepEqual(
    others.map((l) => l.id),
    ["l2"],
    "only lines in other chapters listed in rail other lines",
  );
  assert.equal(otherLinesForRail(summaries, "l2", "1:1", turns).length, 1);

  assert.equal(branchLaterTurnCount("t2", turns), 1);
  assert.equal(branchLaterTurnCount("t3", turns), 0);
  assert.equal(branchLaterTurnCount("unknown", turns), null);
  assert.deepEqual(
    turnsUpToPage(turns, [turns[0], turns[1]]).map((t) => t.id),
    ["t1", "t2"],
  );
  assert.match(
    branchExplainText({
      fromLabel: "Story point 2",
      activeLineName: "Main",
      laterCount: 1,
      fromEarlierPage: true,
    }),
    /stay on Main, stored/,
  );

  assert.deepEqual(parseTurnBookmarkResponse({ bookmark: { revision: 2, markedAt: NOW } }), {
    revision: 2,
    markedAt: NOW,
  });
  assert.equal(parseTurnBookmarkResponse({ bookmark: null }), null);
  assert.throws(() => parseTurnBookmarkResponse({ bookmark: { revision: 0, markedAt: NOW } }));
  assert.throws(() => parseTurnBookmarkResponse({}));
  const parsedLines = parseLinesResponse({ lines: summaries, activeLineId: "l2", maxLines: 32 });
  assert.equal(parsedLines.lines.length, 2);
  assert.equal(parsedLines.activeLineId, "l2");
  assert.throws(() => parseLinesResponse({ lines: [{ id: "x" }], activeLineId: null, maxLines: 32 }));
});

test("CP4 reader markup and styles pin sticky margin, inline Ideas row, fixed bookmark label, and r20 page-turn copy", () => {
  assert.match(PLAY_STYLES, /\.play-ui \.turn-notes \{[^}]*align-self: stretch;/u);
  assert.match(PLAY_STYLES, /\.play-ui \.turn-notes-inner \{ position: sticky; top: 22px; \}/u);
  assert.ok(
    PLAY_STYLES.includes("padding: 16px var(--gutter) 48px"),
    "bottom padding on stream kept at the approved 48px",
  );
  assert.match(PLAY_STYLES, /\.play-ui \.turn-meta-sep \{[^}]*margin-right: 6px;/u);
  assert.match(PLAY_STYLES, /\.play-ui \.turn-meta-right \{[^}]*text-transform: none;/u);
  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(PLAY_STYLES), false, "no px font sizes in play styles");

  const source = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('aria-label="Mark this moment"'), "bookmark accessible name is fixed");
  assert.equal(
    source.includes("aria-label={bm.marked"),
    false,
    "bookmark aria-label never switches to a command",
  );

  const pageBtnStart = source.indexOf('data-testid="turn-page-button"');
  const pageBtnEnd = source.indexOf("</button>", pageBtnStart);
  const pageBtnBlock = source.slice(pageBtnStart, pageBtnEnd);
  assert.ok(
    pageBtnBlock.includes('"Turn the page: a new story \u2192"'),
    "story-end button uses r20 Turn the page wording",
  );
  assert.ok(pageBtnBlock.includes('"Turn the page \u2192"'), "chapter-end button keeps Turn the page arrow");
  assert.equal(pageBtnBlock.includes("Next chapter"), false, "Next chapter wording removed");
  assert.ok(
    source.includes("storyEndChapterCard: currentPage?.chapterCard?.storyEnd === true,"),
    "Play hides Ideas on a live story-end chapter card",
  );

  const idx = (needle, from = 0) => {
    const found = source.indexOf(needle, from);
    assert.ok(found >= from && found !== -1, `found ${needle}`);
    return found;
  };
  const composeRightAt = idx('className="compose-right"');
  const lineChipAt = idx('data-testid="line-chip"');
  const ideasAt = idx('data-testid="ideas"', composeRightAt);
  const ideasToggleAt = idx('data-testid="ideas-toggle"', ideasAt);
  const intentSwitchAt = idx('className="intent-switch"', composeRightAt);
  const formAt = idx('id="tavola-action-form"', composeRightAt);
  const ideasPanelAt = idx('id="tavola-ideas-panel"', formAt);
  const composerTextAt = idx('data-testid="composer-text"', formAt);
  assert.ok(lineChipAt < composeRightAt, "line chip is in Here & Now row before compose-right");
  assert.ok(
    composeRightAt < ideasAt &&
      ideasAt < ideasToggleAt &&
      ideasToggleAt < intentSwitchAt &&
      intentSwitchAt < formAt &&
      formAt < ideasPanelAt &&
      ideasPanelAt < composerTextAt,
    "Ideas summary sits in Here & Now row before Say/Do and panel renders above composer input",
  );
  const detailsEnd = source.indexOf("</details>", ideasAt);
  assert.ok(detailsEnd > ideasToggleAt && detailsEnd < formAt, "Ideas details closes before the form panel");
  assert.equal(
    source.slice(ideasAt, detailsEnd).includes('className="ideas-panel"'),
    false,
    "panel div is not inside flex-row details",
  );
});

test("History head moves await full campaign-detail refresh and select missing tip probes side-effect-free", () => {
  const historySource = readFileSync(new URL("../src/client/views/history.tsx", import.meta.url), "utf8");
  assert.ok(
    historySource.includes("await onHeadMoved(result);"),
    "History awaits onHeadMoved before announcing",
  );

  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  const applyAt = playSource.indexOf("const applyHeadMoved = useCallback(");
  assert.ok(applyAt >= 0, "applyHeadMoved present");
  const applyEnd = playSource.indexOf("const applyCampaignWrite", applyAt);
  const applyBlock = playSource.slice(applyAt, applyEnd);
  assert.ok(
    applyBlock.includes("await refreshDetail();"),
    "applyHeadMoved awaits full campaign-detail refresh",
  );
  assert.ok(
    applyBlock.includes("activeLineId: result.activeLineId"),
    "applyHeadMoved also merges returned activeLineId",
  );

  const serviceSource = readFileSync(new URL("../src/server/service.ts", import.meta.url), "utf8");
  const selectAt = serviceSource.indexOf("async handleSelectLine(");
  const historyHandlerAt = serviceSource.indexOf("async handleGetHistory(", selectAt);
  const selectBlock = serviceSource.slice(selectAt, historyHandlerAt);
  assert.equal(
    selectBlock.includes("loadTargetForHeadMoveInQueue("),
    false,
    "select never probes via side-effecting loadTargetForHeadMoveInQueue",
  );
  assert.equal(
    selectBlock.includes("markProgressNodeLost("),
    false,
    "select never writes standalone lost markers before recovery",
  );
  assert.ok(
    selectBlock.includes("if (!recovered.ok) return this.recoveryFailureResult(recovered);"),
    "recovery failure propagated",
  );
  assert.ok(
    selectBlock.includes("const freshRead = await this.store.readProgress(campaignId);"),
    "re-reads after recovery",
  );
});
