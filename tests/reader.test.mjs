import test from "node:test";
import assert from "node:assert/strict";
import { paragraphIndexAtOffset, splitParagraphs } from "../src/core/paragraphs.ts";
import {
  READER_PAGE_TURN_LIMIT,
  arrivalParagraphInTurn,
  firstKnownTurnIndex,
  firstPresentTurnIndex,
  firstQuestTurnIndex,
  nameParagraphInTurn,
  planReaderWalk,
  readerHereNow,
  readerPersonLabel,
  readerPersonPositions,
} from "../src/core/reader.ts";
import { formatStoredRoll, storedRollLine } from "../src/core/roll-format.ts";
import { labelledStoryParagraphs, rollLineText } from "../src/client/pure.ts";
import { getReader, TavolaApiError } from "../src/client/api.ts";
import { formatReaderTurnRoll, rollFormatInputFor } from "../src/client/reader/page.ts";
import { parseReaderPage } from "../src/client/reader/types.ts";
import {
  contrastRatio,
  deriveHourTone,
  hexToRgb,
  parseThemePreference,
  resolveThemeMode,
} from "../src/client/reader/tone.ts";
import {
  appendEarlierChunk,
  buildChapterPages,
  buildRailModel,
  canAppendEarlierChunk,
  chapterAdvanceAnnouncement,
  chunksWithSpeakerLabels,
  flattenReaderChunks,
  liveCurrentReaderProjection,
  pageNavigationAnnouncement,
  pagesMarkdown,
  chapterMarkdown,
  readerDueLine,
  readerHeadTipReady,
  resultAnnouncementForTurn,
  showPageReturnBar,
  turnPlainText,
} from "../src/client/reader/model.ts";
import { PLAY_STYLES } from "../src/client/play-styles.ts";
import { segmentParagraphQuotes } from "../src/client/reader/prose-segments.ts";
import {
  FORCED_BACK_OFF_COST_TEXT,
  FORCED_ROLL_RULE_TEXT,
  pendingCheckPresentation,
  rollBandClass,
} from "../src/client/checks/model.ts";
import { d20FaceLabels, idleDieModel, settledDieModel, spinDieModel } from "../src/client/checks/d20.ts";
import { overlayInertFlags, tabWrapTarget } from "../src/client/ui/modal.ts";

function turn(overrides = {}) {
  return {
    turnId: "turn:1",
    kind: "act",
    prose: "",
    npcs: [],
    presentIds: [],
    speakerQuotes: [],
    ...overrides,
  };
}

function npc(overrides = {}) {
  return {
    id: "npc:1",
    name: "Mara Quell",
    knownToPlayer: true,
    status: "active",
    ...overrides,
  };
}

function context(overrides = {}) {
  return {
    knownAtAnchor: new Set(),
    anchorIsChainStart: true,
    presentBeforePage: new Set(),
    ...overrides,
  };
}

test("splitParagraphs carries offsets through the shared blank-line rule", () => {
  assert.deepEqual(splitParagraphs(""), []);
  assert.deepEqual(splitParagraphs("   \n\n  "), []);
  const prose = "First paragraph.\n\nSecond one\nwith a line.\n\n\nThird.";
  const spans = splitParagraphs(prose);
  assert.equal(spans.length, 3);
  assert.deepEqual(
    spans.map((span) => span.text),
    ["First paragraph.", "Second one\nwith a line.", "Third."],
  );
  for (const span of spans) {
    assert.equal(prose.slice(span.start, span.end), span.text);
  }
  assert.equal(spans[0].start, 0);
  assert.equal(spans[1].start, prose.indexOf("Second"));
  assert.equal(spans[2].start, prose.indexOf("Third"));
  assert.equal(splitParagraphs("a\nb").length, 1);
  assert.equal(splitParagraphs("a\n\nb").length, 2);
  const padded = splitParagraphs("  hello  \n\n  world");
  assert.equal(padded.length, 2);
  assert.equal(padded[0].text, "hello");
  assert.equal("  hello  \n\n  world".slice(padded[0].start, padded[0].end), "hello");
});

test("paragraphIndexAtOffset maps raw offsets to paragraphs", () => {
  const spans = splitParagraphs("Alpha beta.\n\nGamma delta.");
  assert.equal(paragraphIndexAtOffset(spans, 0), 0);
  assert.equal(paragraphIndexAtOffset(spans, 5), 0);
  assert.equal(paragraphIndexAtOffset(spans, spans[1].start), 1);
  assert.equal(paragraphIndexAtOffset(spans, spans[1].end - 1), 1);
  assert.equal(paragraphIndexAtOffset(spans, 12), null);
  assert.equal(paragraphIndexAtOffset(spans, 999), null);
});

test("planReaderWalk walks ancestors, skips corrections, and pages with a cursor", () => {
  const nodes = [
    { turnId: "t1", parentId: null, kind: "opening" },
    { turnId: "t2", parentId: "t1", kind: "act" },
    { turnId: "t3", parentId: "t2", kind: "correction" },
    { turnId: "t4", parentId: "t3", kind: "act" },
    { turnId: "t5", parentId: "t4", kind: "roll" },
  ];
  const full = planReaderWalk(nodes, { tipTurnId: "t5", limit: READER_PAGE_TURN_LIMIT });
  assert.equal(full.ok, true);
  assert.deepEqual(full.plan.turnIds, ["t5", "t4", "t2", "t1"]);
  assert.equal(full.plan.reachedStart, true);
  assert.equal(full.plan.skippedLost, 0);

  const limited = planReaderWalk(nodes, { tipTurnId: "t5", limit: 2 });
  assert.equal(limited.ok, true);
  assert.deepEqual(limited.plan.turnIds, ["t5", "t4"]);
  assert.equal(limited.plan.reachedStart, false);

  const paged = planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "t4", limit: 25 });
  assert.equal(paged.ok, true);
  assert.deepEqual(paged.plan.turnIds, ["t2", "t1"]);
  assert.equal(paged.plan.reachedStart, true);

  const pagedCorrection = planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "t3", limit: 25 });
  assert.equal(pagedCorrection.ok, true);
  assert.deepEqual(pagedCorrection.plan.turnIds, ["t2", "t1"]);

  assert.deepEqual(planReaderWalk(nodes, { tipTurnId: "nope", limit: 25 }), {
    ok: false,
    code: "tip_not_found",
  });
  assert.deepEqual(planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "nope", limit: 25 }), {
    ok: false,
    code: "before_not_found",
  });

  const empty = planReaderWalk(nodes, { tipTurnId: null, limit: 25 });
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.plan.turnIds, []);
  assert.equal(empty.plan.reachedStart, true);
});

test("planReaderWalk skips lost nodes, counts them, and survives cycles", () => {
  const nodes = [
    { turnId: "t1", parentId: null, kind: "opening" },
    { turnId: "t2", parentId: "t1", kind: "act", lost: true },
    { turnId: "t3", parentId: "t2", kind: "act" },
  ];
  const walked = planReaderWalk(nodes, { tipTurnId: "t3", limit: 25 });
  assert.equal(walked.ok, true);
  assert.deepEqual(walked.plan.turnIds, ["t3", "t1"]);
  assert.equal(walked.plan.skippedLost, 1);
  assert.equal(walked.plan.reachedStart, true);

  const lostTip = planReaderWalk(nodes, { tipTurnId: "t2", limit: 25 });
  assert.equal(lostTip.ok, true);
  assert.deepEqual(lostTip.plan.turnIds, ["t1"]);
  assert.equal(lostTip.plan.skippedLost, 1);

  const cycle = [
    { turnId: "a", parentId: "b", kind: "act" },
    { turnId: "b", parentId: "a", kind: "act" },
  ];
  const cycled = planReaderWalk(cycle, { tipTurnId: "a", limit: 25 });
  assert.equal(cycled.ok, true);
  assert.deepEqual(cycled.plan.turnIds, ["a", "b"]);
  assert.equal(cycled.plan.reachedStart, true);

  const broken = planReaderWalk([{ turnId: "x", parentId: "ghost", kind: "act" }], {
    tipTurnId: "x",
    limit: 25,
  });
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.plan.turnIds, ["x"]);
  assert.equal(broken.plan.reachedStart, true);
});

test("nameParagraphInTurn uses whole-word matching and safe fallbacks", () => {
  const prose = "The ferryman nods.\n\nMara Quell steps forward, Mara first.";
  const t = turn({ prose });
  // Full name wins over the first-word term.
  assert.equal(nameParagraphInTurn(t, "Mara Quell"), 1);
  // First-word term (3+ letters) matches when the full name is absent.
  assert.equal(nameParagraphInTurn(turn({ prose: "Mara waves." }), "Mara Quell"), 0);
  // No match at all: the last paragraph of the Turn.
  assert.equal(nameParagraphInTurn(turn({ prose: "One.\n\nTwo.\n\nThree." }), "Mara Quell"), 2);
  // Whole-word boundaries: a shared prefix inside a longer word does not match.
  assert.equal(nameParagraphInTurn(turn({ prose: "Maratha waves." }), "Mara Vell"), 0);
  // Empty prose: no position.
  assert.equal(nameParagraphInTurn(turn({ prose: "" }), "Mara Quell"), null);
});

test("arrivalParagraphInTurn prefers the stored ready quote, then the name, else omits", () => {
  const prose = 'She arrives.\n\n"You are late," Mara Quell says.\n\nThe door closes.';
  const base = turn({ prose, npcs: [npc()], presentIds: ["npc:1"] });
  // The stored ready quote q1 sits in paragraph 1.
  assert.equal(
    arrivalParagraphInTurn({ ...base, speakerQuotes: [{ q: 1, speaker: "npc:1" }] }, "npc:1", "Mara Quell"),
    1,
  );
  // A quote attributed to someone else does not win; the name paragraph does.
  assert.equal(
    arrivalParagraphInTurn({ ...base, speakerQuotes: [{ q: 1, speaker: "npc:2" }] }, "npc:1", "Mara Quell"),
    1,
  );
  // No quote and no name: no inline arrival.
  assert.equal(
    arrivalParagraphInTurn(
      turn({ prose: "Someone breathes behind you.", npcs: [npc()], presentIds: ["npc:1"] }),
      "npc:1",
      "Mara Quell",
    ),
    null,
  );
  // Opening Turns never carry an inline arrival.
  assert.equal(
    arrivalParagraphInTurn(
      turn({
        kind: "opening",
        prose: '"Welcome," Mara Quell says.',
        npcs: [npc()],
        presentIds: ["npc:1"],
        speakerQuotes: [{ q: 1, speaker: "npc:1" }],
      }),
      "npc:1",
      "Mara Quell",
    ),
    null,
  );
  // An unsupported quote scan falls back to the name paragraph, not a crash.
  assert.equal(
    arrivalParagraphInTurn(
      turn({
        prose: 'Unclosed "quote and Mara Quell here.',
        npcs: [npc()],
        presentIds: ["npc:1"],
        speakerQuotes: [{ q: 1, speaker: "npc:1" }],
      }),
      "npc:1",
      "Mara Quell",
    ),
    0,
  );
});

test("readerPersonLabel never shows a name while it is unsafe", () => {
  assert.equal(readerPersonLabel(npc(), true), "Mara Quell");
  // Unsafe name: the name-free role wins.
  assert.equal(readerPersonLabel(npc({ role: "Ferryman" }), false), "Ferryman");
  // Then the appearance, cut to the bound.
  const longAppearance = "Tall. ".repeat(40);
  const cut = readerPersonLabel(npc({ appearance: longAppearance }), false);
  assert.ok(cut !== null && [...cut].length <= 121);
  assert.equal(cut.includes("Mara"), false);
  // A role or appearance that contains the name is rejected.
  assert.equal(readerPersonLabel(npc({ role: "Mara Quell's guide" }), false), null);
  // A safe role wins; the name-containing appearance is never reached.
  assert.equal(readerPersonLabel(npc({ role: "Guide", appearance: "Mara Quell is tall." }), false), "Guide");
  // Appearance alone containing the name: no safe label.
  assert.equal(readerPersonLabel(npc({ appearance: "Mara Quell is tall." }), false), null);
  // First-word term leaks are rejected too.
  assert.equal(readerPersonLabel(npc({ role: "Mara's guide" }), false), null);
  // Neither role nor appearance: no label.
  assert.equal(readerPersonLabel(npc({ role: "  " }), false), null);
});

test("readerPersonPositions emits first-chain-Turn markers exactly once with ancestor context", () => {
  const turns = [
    turn({
      turnId: "t1",
      kind: "opening",
      prose: "Rain falls on the dock.",
      npcs: [npc({ knownToPlayer: false, role: "Stranger" })],
      presentIds: ["npc:1"],
    }),
    turn({
      turnId: "t2",
      kind: "act",
      prose: "Mara Quell introduces herself.",
      npcs: [npc()],
      presentIds: ["npc:1"],
    }),
    turn({
      turnId: "t3",
      kind: "act",
      prose: "She leaves.",
      npcs: [npc()],
      presentIds: [],
    }),
  ];
  // First known and first present are mid-page: both markers emit.
  const mid = readerPersonPositions(turns, context());
  const introduced = mid.filter((position) => position.kind === "introduced");
  assert.equal(introduced.length, 1);
  assert.equal(introduced[0].turnId, "t2");
  assert.equal(introduced[0].label, "Mara Quell");
  assert.equal(introduced[0].paragraphIndex, 0);
  assert.equal(introduced[0].known, true, "an introduction is known by construction");
  // The arrival at the opening is skipped (opening Turns carry no arrival).
  assert.equal(mid.filter((position) => position.kind === "arrives").length, 0);

  // Oldest-page-Turn known with an anchor that knows them: introduced before
  // the page, so the marker is suppressed (it emitted on an earlier page).
  const anchored = readerPersonPositions(turns.slice(1), {
    knownAtAnchor: new Set(["npc:1"]),
    anchorIsChainStart: false,
    presentBeforePage: new Set(["npc:1"]),
  });
  assert.equal(anchored.filter((position) => position.kind === "introduced").length, 0);
  assert.equal(anchored.filter((position) => position.kind === "arrives").length, 0);

  // Oldest-page-Turn known with an anchor that does NOT know them: first known
  // on this page, so the marker emits (limit=1 semantics).
  const anchorUnaware = readerPersonPositions(turns.slice(1), {
    knownAtAnchor: new Set(),
    anchorIsChainStart: false,
    presentBeforePage: new Set(),
  });
  assert.equal(anchorUnaware.filter((position) => position.kind === "introduced").length, 1);
  // Present before the page suppresses the arrival even when the anchor does
  // not know them.
  const presentEarlier = readerPersonPositions(turns.slice(1), {
    knownAtAnchor: new Set(),
    anchorIsChainStart: false,
    presentBeforePage: new Set(["npc:1"]),
  });
  assert.equal(presentEarlier.filter((position) => position.kind === "arrives").length, 0);

  // Chain start with nothing earlier: both marker kinds emit at the oldest Turn.
  const chainStart = readerPersonPositions(turns.slice(1), context());
  assert.equal(chainStart.filter((position) => position.kind === "introduced").length, 1);
});

test("same-Turn arrival before the name keeps a name-free label (r20)", () => {
  // The person arrives with a spoken quote in paragraph 1; their name first
  // appears in paragraph 2 of the same Turn. The arrival must not use the name.
  const turns = [
    turn({
      turnId: "t1",
      kind: "act",
      prose:
        'A cloaked figure blocks the road.\n\n"Turn back," the figure says.\n\nMara Quell lowers her hood.',
      npcs: [npc({ role: "Cloaked figure" })],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
  ];
  const positions = readerPersonPositions(turns, context());
  const arrival = positions.find((position) => position.kind === "arrives");
  assert.ok(arrival, "arrival located by the stored ready quote");
  assert.equal(arrival.paragraphIndex, 1, "arrival at the quote paragraph");
  assert.equal(arrival.label, "Cloaked figure", "name-free role before the name position");
  assert.equal(arrival.label.includes("Mara"), false);
  // The known flag carries the Turn's knownToPlayer state, independent of
  // label safety: this arrival is known but its name is not safe yet.
  assert.equal(arrival.known, true);
  const introduced = positions.find((position) => position.kind === "introduced");
  assert.ok(introduced);
  assert.equal(introduced.paragraphIndex, 2, "introduction at the name paragraph");
  assert.equal(introduced.label, "Mara Quell");

  // An arrival at or after the name position may use the name.
  const afterName = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: 'Mara Quell lowers her hood.\n\n"Turn back," she says.',
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
  ];
  const afterPositions = readerPersonPositions(afterName, context());
  const afterArrival = afterPositions.find((position) => position.kind === "arrives");
  assert.ok(afterArrival);
  assert.equal(afterArrival.paragraphIndex, 1);
  assert.equal(afterArrival.label, "Mara Quell", "name safe at/after its first position");
  assert.equal(afterArrival.known, true);

  // An arrival in an earlier Turn than the name keeps the fallback label.
  const earlierTurn = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: '"Turn back," the figure says.',
      npcs: [npc({ knownToPlayer: false, role: "Cloaked figure" })],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
    turn({
      turnId: "t2",
      kind: "act",
      prose: "Mara Quell lowers her hood.",
      npcs: [npc()],
      presentIds: ["npc:1"],
    }),
  ];
  const earlierPositions = readerPersonPositions(earlierTurn, context());
  const earlierArrival = earlierPositions.find((position) => position.kind === "arrives");
  assert.ok(earlierArrival);
  assert.equal(earlierArrival.turnId, "t1");
  assert.equal(earlierArrival.label, "Cloaked figure");
  assert.equal(earlierArrival.known, false, "an unknown arrival carries known: false");
});

test("readerHereNow keeps unknown present people visible with safe labels", () => {
  const base = {
    presentIds: ["npc:1", "npc:2", "npc:3", "npc:4"],
    quests: [],
    facts: [
      {
        id: "fact:1",
        text: "Mara knows the locks.",
        kind: "clue",
        aboutId: "npc:1",
        status: "active",
        due: null,
      },
    ],
  };
  // Known person: name label and aboutId notes.
  const known = readerHereNow({
    ...base,
    npcs: [npc({ id: "npc:1", name: "Mara Quell", role: "Guide" })],
    presentIds: ["npc:1"],
  });
  assert.equal(known.people.length, 1);
  assert.equal(known.people[0].known, true);
  assert.equal(known.people[0].name, "Mara Quell");
  assert.equal(known.people[0].label, "Mara Quell");
  assert.deepEqual(known.people[0].notes, ["Mara knows the locks."]);

  // Unknown person with a role: visible with the name-free role label.
  const withRole = readerHereNow({
    ...base,
    npcs: [npc({ id: "npc:2", name: "Hidden Name", knownToPlayer: false, role: "Hooded figure" })],
    presentIds: ["npc:2"],
    facts: [],
  });
  assert.equal(withRole.people.length, 1);
  assert.equal(withRole.people[0].known, false);
  assert.equal(withRole.people[0].name, undefined, "no name while unknown");
  assert.equal(withRole.people[0].label, "Hooded figure");
  assert.deepEqual(withRole.people[0].notes, []);
  assert.equal(JSON.stringify(withRole).includes("Hidden Name"), false);

  // Unknown person with appearance only: bounded appearance label.
  const withAppearance = readerHereNow({
    ...base,
    npcs: [
      npc({
        id: "npc:3",
        name: "Hidden Name",
        knownToPlayer: false,
        appearance: "Tall. ".repeat(40),
      }),
    ],
    presentIds: ["npc:3"],
    facts: [],
  });
  assert.equal(withAppearance.people.length, 1);
  assert.equal(withAppearance.people[0].known, false);
  assert.ok([...withAppearance.people[0].label].length <= 121);
  assert.equal(JSON.stringify(withAppearance).includes("Hidden Name"), false);

  // Unknown person with no safe label (role contains the name, no appearance):
  // omitted.
  const noLabel = readerHereNow({
    ...base,
    npcs: [npc({ id: "npc:4", name: "Hidden Name", knownToPlayer: false, role: "Hidden Name's guide" })],
    presentIds: ["npc:4"],
    facts: [],
  });
  assert.equal(noLabel.people.length, 0);

  // Inactive and absent people stay out.
  const inactive = readerHereNow({
    ...base,
    npcs: [
      npc({ id: "npc:5", knownToPlayer: false, status: "inactive", role: "Ghost" }),
      npc({ id: "npc:6", knownToPlayer: false, role: "Away" }),
    ],
    presentIds: ["npc:5"],
    facts: [],
  });
  assert.equal(inactive.people.length, 0);

  // A free-text status note does not hide a present person, dead included;
  // only the Records-failure Ideas fallback refuses to address a dead person.
  const noted = readerHereNow({
    ...base,
    npcs: [npc({ id: "npc:7", status: "busy at the desk" }), npc({ id: "npc:8", status: "dead" })],
    presentIds: ["npc:7", "npc:8"],
    facts: [],
  });
  assert.deepEqual(
    noted.people.map((person) => person.id),
    ["npc:7", "npc:8"],
  );
});

test("readerHereNow omits raw appearance for an unknown person with a safe role", () => {
  const name = "Vesper Quill";
  const safeRole = "Hooded figure";
  const unsafeAppearance = `${name} under a CRIMSON_CLOAK_SENTINEL`;
  const view = readerHereNow({
    npcs: [
      npc({
        id: "npc:1",
        name,
        knownToPlayer: false,
        role: safeRole,
        appearance: unsafeAppearance,
      }),
    ],
    presentIds: ["npc:1"],
    quests: [],
    facts: [],
  });
  assert.equal(view.people.length, 1);
  const person = view.people[0];
  assert.deepEqual(person, {
    id: "npc:1",
    known: false,
    label: safeRole,
    notes: [],
  });
  assert.deepEqual(Object.keys(person).sort(), ["id", "known", "label", "notes"]);

  for (const serialized of [JSON.stringify(person), JSON.stringify(view)]) {
    assert.equal(serialized.includes(name), false, "unknown name never appears");
    assert.equal(serialized.includes(unsafeAppearance), false, "raw appearance text never appears");
    assert.equal(serialized.includes("CRIMSON_CLOAK_SENTINEL"), false, "appearance sentinel never appears");
    assert.equal(serialized.includes(safeRole), true, "safe label remains");
  }

  const page = parseReaderPage(
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: { people: [person], quests: [], learned: [], carrying: [] },
        }),
      ],
    }),
  );
  assert.ok(page);
  assert.deepEqual(page.turns[0].hereNow.people[0], person);
});

test("readerHereNow omits raw role for an unknown person with a safe appearance", () => {
  const name = "Sable Wren";
  const unsafeRole = `${name}, the OCHRE_WARDEN_SENTINEL`;
  const safeAppearance = "A tall figure in a grey cloak";
  const view = readerHereNow({
    npcs: [
      npc({
        id: "npc:1",
        name,
        knownToPlayer: false,
        role: unsafeRole,
        appearance: safeAppearance,
      }),
      npc({
        id: "npc:2",
        name: "Mara Quell",
        knownToPlayer: true,
        role: "Guide",
        appearance: "Weathered coat",
      }),
    ],
    presentIds: ["npc:1", "npc:2"],
    quests: [],
    facts: [],
  });
  assert.equal(view.people.length, 2);
  const person = view.people.find((entry) => entry.id === "npc:1");
  assert.deepEqual(person, {
    id: "npc:1",
    known: false,
    label: safeAppearance,
    notes: [],
  });
  assert.deepEqual(Object.keys(person).sort(), ["id", "known", "label", "notes"]);

  // Known people keep their name, raw role, and appearance unchanged.
  const known = view.people.find((entry) => entry.id === "npc:2");
  assert.deepEqual(known, {
    id: "npc:2",
    known: true,
    name: "Mara Quell",
    label: "Mara Quell",
    role: "Guide",
    appearance: "Weathered coat",
    notes: [],
  });

  for (const serialized of [JSON.stringify(person), JSON.stringify(view)]) {
    assert.equal(serialized.includes(name), false, "unknown name never appears");
    assert.equal(serialized.includes(unsafeRole), false, "raw role text never appears");
    assert.equal(serialized.includes("OCHRE_WARDEN_SENTINEL"), false, "role sentinel never appears");
    assert.equal(serialized.includes(safeAppearance), true, "safe label remains");
  }

  const page = parseReaderPage(
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: { people: [person], quests: [], learned: [], carrying: [] },
        }),
      ],
    }),
  );
  assert.ok(page);
  assert.deepEqual(page.turns[0].hereNow.people[0], person);
});

test("readerHereNow derives quests, learned facts, and carrying from public state", () => {
  const view = readerHereNow({
    npcs: [npc({ id: "npc:1", name: "Mara Quell", role: "Guide", appearance: "Tall." })],
    presentIds: ["npc:1"],
    quests: [
      { id: "quest:1", title: "Open quest", kind: "main", status: "active", objective: "Do it.", due: null },
      {
        id: "quest:2",
        title: "Offered quest",
        kind: "side",
        status: "offered",
        objective: "Consider it.",
        stakes: "Something.",
        due: { day: 3, part: "morning" },
      },
      { id: "quest:3", title: "Done quest", kind: "side", status: "resolved", objective: "Done.", due: null },
    ],
    facts: [
      {
        id: "fact:1",
        text: "Mara knows the locks.",
        kind: "clue",
        aboutId: "npc:1",
        status: "active",
        due: null,
      },
      { id: "fact:2", text: "A closed note.", kind: "clue", aboutId: "npc:1", status: "closed", due: null },
      { id: "fact:3", text: "The tide rises.", kind: "clue", status: "active", due: null },
      { id: "fact:4", text: "Rope and hook.", kind: "possession", status: "active", due: null },
      { id: "fact:5", text: "Old scene fact.", kind: "scene", status: "active", due: null },
      { id: "fact:6", text: "A promise.", kind: "promise", status: "active", due: null },
    ],
  });
  assert.deepEqual(
    view.people.map((person) => person.id),
    ["npc:1"],
  );
  assert.deepEqual(view.people[0].notes, ["Mara knows the locks."]);
  assert.deepEqual(
    view.quests.map((quest) => quest.id),
    ["quest:1", "quest:2"],
  );
  assert.deepEqual(
    view.learned.map((fact) => fact.id),
    ["fact:1", "fact:3", "fact:6"],
  );
  assert.deepEqual(view.carrying, ["Rope and hook."]);
});

test("firstQuestTurnIndex finds the first turn whose public state contains the quest", () => {
  const turns = [
    { quests: [] },
    { quests: [{ id: "quest:1" }] },
    { quests: [{ id: "quest:1" }, { id: "quest:2" }] },
  ];
  assert.equal(firstQuestTurnIndex(turns, "quest:1"), 1);
  assert.equal(firstQuestTurnIndex(turns, "quest:2"), 2);
  assert.equal(firstQuestTurnIndex(turns, "quest:9"), null);
  assert.equal(firstKnownTurnIndex([turn({ npcs: [npc({ knownToPlayer: false })] })], "npc:1"), null);
  assert.equal(firstPresentTurnIndex([turn({ presentIds: [] })], "npc:1"), null);
});

test("formatStoredRoll covers every band, instant and forced checks from stored values", () => {
  const base = {
    dice: [14],
    total: 14,
    tier: "risky",
    baseTier: "risky",
    edge: null,
    backOff: "allowed",
    instant: false,
  };
  const success = formatStoredRoll({ ...base, band: "success" });
  assert.equal(success.bandLabel, "Success");
  assert.equal(success.title, "Success");
  assert.equal(success.line, "Risky roll: 14 on d20 (needs 11+) — Success");
  assert.equal(success.naturalNote, null);
  assert.equal(success.dieFace, "14");
  assert.equal(success.total, 14);
  assert.equal(success.instant, false);
  assert.equal(success.forced, false);
  assert.equal(success.backOffAllowed, true);

  const crit = formatStoredRoll({ ...base, dice: [20], total: 20, band: "critical_success" });
  assert.equal(crit.bandLabel, "Critical success");
  assert.equal(crit.naturalNote, "natural 20");
  assert.equal(crit.line, "Risky roll: natural 20 on d20 (needs 11+) — Critical success");

  const miss = formatStoredRoll({ ...base, dice: [7], total: 7, band: "miss" });
  assert.equal(miss.bandLabel, "Miss");
  assert.equal(miss.line, "Risky roll: 7 on d20 (needs 11+) — Miss");
  assert.equal(miss.naturalNote, null);

  const critMiss = formatStoredRoll({ ...base, dice: [1], total: 1, band: "critical_miss" });
  assert.equal(critMiss.bandLabel, "Critical miss");
  assert.equal(critMiss.naturalNote, "natural 1");
  assert.equal(critMiss.line, "Risky roll: natural 1 on d20 (needs 11+) — Critical miss");

  const instant = formatStoredRoll({
    ...base,
    dice: [5],
    total: 5,
    tier: "easy",
    baseTier: "easy",
    band: "miss",
    instant: true,
  });
  assert.equal(instant.instant, true);
  assert.equal(instant.line, "Easy roll: 5 on d20 (needs 6+) — Miss");

  const forced = formatStoredRoll({ ...base, band: "success", backOff: "none" });
  assert.equal(forced.forced, true);
  assert.equal(forced.backOffAllowed, false);
  const allowed = formatStoredRoll({ ...base, band: "success", backOff: "allowed" });
  assert.equal(allowed.backOffAllowed, true);

  const strength = formatStoredRoll({
    ...base,
    dice: [9],
    total: 14,
    tier: "easy",
    baseTier: "risky",
    edge: { label: "stealth", kind: "strength" },
    band: "success",
  });
  assert.equal(strength.line, "Risky roll, stealth +5: 9 + 5 = 14 (needs 11+) — Success");

  const weakness = formatStoredRoll({
    ...base,
    dice: [12],
    total: 12,
    tier: "hard",
    baseTier: "risky",
    edge: { label: "brawling", kind: "weakness" },
    band: "miss",
  });
  assert.equal(weakness.line, "Hard roll, weak: brawling −3: 12 on d20 (needs 14+) — Miss");

  const multi = formatStoredRoll({
    ...base,
    dice: [10, 10],
    total: 20,
    tier: null,
    baseTier: null,
    band: "success",
  });
  assert.equal(multi.line, "Roll: 10 + 10 on d20 — Success");
  assert.equal(multi.dieFace, "10 + 10");
});

test("the shared formatter drives screen, copy, and Markdown with one identical line", () => {
  const cases = [
    { tier: "risky", baseTier: "risky", edge: null, dice: [14], total: 14, band: "success" },
    { tier: "easy", baseTier: "easy", edge: null, dice: [20], total: 20, band: "critical_success" },
    { tier: "hard", baseTier: "hard", edge: null, dice: [3], total: 3, band: "miss" },
    { tier: "desperate", baseTier: "desperate", edge: null, dice: [1], total: 1, band: "critical_miss" },
    {
      tier: "easy",
      baseTier: "risky",
      edge: { label: "stealth", kind: "strength" },
      dice: [9],
      total: 14,
      band: "success",
    },
    {
      tier: "hard",
      baseTier: "risky",
      edge: { label: "brawling", kind: "weakness" },
      dice: [12],
      total: 12,
      band: "miss",
    },
    { tier: null, baseTier: null, edge: null, dice: [17], total: 17, band: "success" },
    { tier: "routine", baseTier: "routine", edge: null, dice: [2], total: 2, band: "miss" },
  ];
  for (const input of cases) {
    const screen = rollLineText(input);
    const shared = storedRollLine(input);
    const formatted = formatStoredRoll({
      dice: input.dice,
      total: input.total,
      band: input.band,
      tier: input.tier,
      baseTier: input.baseTier,
      edge: input.edge,
      backOff: "allowed",
      instant: false,
    });
    assert.equal(formatted.line, screen, `screen line for ${JSON.stringify(input)}`);
    assert.equal(shared, screen, `shared line for ${JSON.stringify(input)}`);
    assert.equal(`Roll: ${formatted.line}`, `Roll: ${screen}`);
  }
});

function wellFormedTurn(overrides = {}) {
  return {
    id: "turn:1",
    parentId: null,
    kind: "opening",
    storyPoint: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    action: null,
    prose: "Rain falls.",
    recap: "Rain.",
    check: null,
    roll: null,
    backOff: null,
    chapterEnd: null,
    chapterCard: null,
    scene: { location: "Dock", presentIds: [], time: { day: 1, part: "morning" } },
    story: { number: 1, chapter: 1, chapters: 3, ended: false },
    hereNow: {
      people: [{ id: "npc:1", known: true, name: "Mara Quell", label: "Mara Quell", notes: [] }],
      quests: [],
      learned: [],
      carrying: [],
    },
    introductions: [
      { npcId: "npc:1", paragraphIndex: 0, kind: "introduced", label: "Mara Quell", known: true },
    ],
    bookmarked: false,
    bookmarkRevision: null,
    ...overrides,
  };
}

function wellFormedPage(overrides = {}) {
  return {
    tipTurnId: "turn:1",
    headTurnId: "turn:1",
    before: null,
    skippedUnreadable: 0,
    turns: [wellFormedTurn()],
    ...overrides,
  };
}

test("client reader helpers join rolls with their offering check and format them", () => {
  const offeringCheck = {
    id: "check:1:abc:0",
    tier: "risky",
    baseTier: "risky",
    edge: null,
    stake: "Force the gate",
    onMiss: "The guard sees you",
    backOff: "allowed",
    percent: { success: 50, miss: 50 },
  };
  const offering = {
    ...wellFormedTurn(),
    id: "turn:1",
    kind: "act",
    check: offeringCheck,
    action: { kind: "do", text: "Force the gate." },
  };
  const rollTurn = {
    ...wellFormedTurn(),
    id: "turn:2",
    parentId: "turn:1",
    kind: "roll",
    check: null,
    roll: { checkId: "check:1:abc:0", dice: [14], total: 14, band: "success" },
  };
  const input = rollFormatInputFor(rollTurn, [offering, rollTurn]);
  assert.ok(input);
  assert.equal(input.tier, "risky");
  assert.equal(input.instant, false);
  const formatted = formatReaderTurnRoll(rollTurn, [offering, rollTurn]);
  assert.equal(formatted.line, "Risky roll: 14 on d20 (needs 11+) — Success");

  const resolvedRollTurn = { ...rollTurn, check: offeringCheck };
  assert.equal(rollFormatInputFor(resolvedRollTurn, [resolvedRollTurn]).tier, "risky");

  const instantTurn = {
    ...wellFormedTurn(),
    id: "turn:3",
    kind: "act",
    check: { ...offeringCheck, tier: "easy", baseTier: "easy" },
    roll: { checkId: "check:3:abc:0", dice: [5], total: 5, band: "miss" },
  };
  const instantInput = rollFormatInputFor(instantTurn, [instantTurn]);
  assert.equal(instantInput.instant, true);
  assert.equal(
    formatReaderTurnRoll(instantTurn, [instantTurn]).line,
    "Easy roll: 5 on d20 (needs 6+) — Miss",
  );

  assert.equal(rollFormatInputFor(offering, [offering]), null);
  assert.equal(formatReaderTurnRoll(offering, [offering]), null);

  const forcedTurn = { ...instantTurn, check: { ...offeringCheck, backOff: "none" } };
  assert.equal(formatReaderTurnRoll(forcedTurn, [forcedTurn]).backOffAllowed, false);

  // A back-off Turn joins its offering check the same way.
  const backOffTurn = {
    ...wellFormedTurn(),
    id: "turn:4",
    kind: "back_off",
    backOff: { checkId: "check:1:abc:0" },
    check: offeringCheck,
  };
  assert.equal(rollFormatInputFor(backOffTurn, [backOffTurn]), null, "no stored roll on a back-off Turn");
});

test("parseReaderPage validates every nested field the reader and formatter consume", () => {
  const parsed = parseReaderPage(wellFormedPage());
  assert.ok(parsed);
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].hereNow.people[0].label, "Mara Quell");
  assert.equal(parsed.turns[0].introductions[0].label, "Mara Quell");

  const rollTurn = wellFormedTurn({
    kind: "roll",
    check: {
      id: "check:1:abc:0",
      tier: "risky",
      baseTier: "risky",
      edge: null,
      stake: "Force the gate",
      onMiss: "The guard sees you",
      backOff: "allowed",
      onBackOff: "The fence keeps your deposit.",
      percent: { success: 50, miss: 50 },
    },
    roll: { checkId: "check:1:abc:0", dice: [14], total: 14, band: "success" },
  });
  const withRoll = parseReaderPage(wellFormedPage({ turns: [rollTurn] }));
  assert.ok(withRoll);
  // The formatter never throws on a parsed page.
  assert.equal(
    formatReaderTurnRoll(withRoll.turns[0], withRoll.turns).line,
    "Risky roll: 14 on d20 (needs 11+) — Success",
  );

  const broken = [
    null,
    42,
    {},
    wellFormedPage({ turns: "nope" }),
    wellFormedPage({ skippedUnreadable: -1 }),
    wellFormedPage({ before: 7 }),
    wellFormedPage({ turns: [wellFormedTurn({ prose: 7 })] }),
    wellFormedPage({ turns: [wellFormedTurn({ kind: "correction" })] }),
    wellFormedPage({ turns: [wellFormedTurn({ action: { kind: "shout", text: "x" } })] }),
    wellFormedPage({ turns: [wellFormedTurn({ action: { kind: "say" } })] }),
    wellFormedPage({
      turns: [wellFormedTurn({ roll: { checkId: "c", dice: "14", total: 14, band: "success" } })],
    }),
    wellFormedPage({
      turns: [wellFormedTurn({ roll: { checkId: "c", dice: [0], total: 0, band: "success" } })],
    }),
    wellFormedPage({
      turns: [wellFormedTurn({ roll: { checkId: "c", dice: [14], total: "14", band: "success" } })],
    }),
    wellFormedPage({ turns: [wellFormedTurn({ roll: { checkId: "c", dice: [14], total: 14 } })] }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          check: {
            id: "c",
            tier: "risky",
            baseTier: "risky",
            edge: null,
            stake: 5,
            onMiss: "x",
            backOff: "allowed",
            percent: { success: 50, miss: 50 },
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          check: {
            id: "c",
            tier: "risky",
            baseTier: "risky",
            edge: { label: "x", kind: "sideways" },
            stake: "s",
            onMiss: "m",
            backOff: "allowed",
            percent: { success: 50, miss: 50 },
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          check: {
            id: "c",
            tier: "risky",
            baseTier: "risky",
            edge: null,
            stake: "s",
            onMiss: "m",
            backOff: "maybe",
            percent: { success: 50, miss: 50 },
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          check: {
            id: "c",
            tier: "risky",
            baseTier: "risky",
            edge: null,
            stake: "s",
            onMiss: "m",
            backOff: "allowed",
            percent: { success: "50", miss: 50 },
          },
        }),
      ],
    }),
    wellFormedPage({ turns: [wellFormedTurn({ backOff: { checkId: 7 } })] }),
    wellFormedPage({
      turns: [
        wellFormedTurn({ scene: { location: "Dock", presentIds: [7], time: { day: 1, part: "morning" } } }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({ scene: { location: "Dock", presentIds: [], time: { day: 1, part: "dawn" } } }),
      ],
    }),
    wellFormedPage({
      turns: [wellFormedTurn({ story: { number: 1, chapter: 1, chapters: 3, ended: "no" } })],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          chapterCard: {
            chapter: 1,
            story: 1,
            storyChapter: 1,
            storyEnd: false,
            title: "T",
            recaps: [7],
            choice: null,
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [{ id: "npc:1", known: true, label: "Mara" }],
            quests: [],
            learned: [],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [{ id: "npc:1", known: false, name: "Mara", label: "Mara" }],
            quests: [],
            learned: [],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [{ id: "npc:1", known: false, role: "Mara's guide", label: "Hooded figure", notes: [] }],
            quests: [],
            learned: [],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [
              { id: "npc:1", known: false, appearance: "Mara's cloak", label: "Hooded figure", notes: [] },
            ],
            quests: [],
            learned: [],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [],
            quests: [
              {
                id: "q",
                title: "T",
                kind: "main",
                status: "active",
                objective: "O",
                due: { day: 1, part: "dawn" },
              },
            ],
            learned: [],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          hereNow: {
            people: [],
            quests: [],
            learned: [{ id: "f", text: 7, kind: "clue", due: null }],
            carrying: [],
          },
        }),
      ],
    }),
    wellFormedPage({
      turns: [wellFormedTurn({ hereNow: { people: [], quests: [], learned: [], carrying: [7] } })],
    }),
    wellFormedPage({ turns: [wellFormedTurn({ introductions: [{ npcId: "npc:1" }] })] }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          introductions: [{ npcId: "npc:1", paragraphIndex: -1, kind: "arrives", label: "x" }],
        }),
      ],
    }),
    wellFormedPage({
      turns: [
        wellFormedTurn({
          introductions: [{ npcId: "npc:1", paragraphIndex: 0, kind: "arrives", label: "x" }],
        }),
      ],
    }),
  ];
  for (const payload of broken) {
    assert.equal(parseReaderPage(payload), null, JSON.stringify(payload)?.slice(0, 120));
  }
});

test("getReader raises a clean TavolaApiError on a malformed payload", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/tavola/campaigns/tavola%3Acampaign%3Aabc/reader?limit=2");
    assert.equal(init?.method, "GET");
    return new Response(
      JSON.stringify({
        tipTurnId: "turn:1",
        headTurnId: "turn:1",
        before: null,
        skippedUnreadable: 0,
        turns: [{ id: "turn:1", kind: "act", roll: { checkId: "c", dice: "14" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  await assert.rejects(getReader("tavola:campaign:abc", { limit: 2 }), (error) => {
    assert.ok(error instanceof TavolaApiError, "clean TavolaApiError, not a TypeError");
    assert.equal(error.message, "The reader response was not valid.");
    return true;
  });
});

function rt(overrides = {}) {
  return {
    ...wellFormedTurn(),
    speakerLabels: [],
    ...overrides,
  };
}

function pageChunk(turns, overrides = {}) {
  return {
    tipTurnId: turns.at(-1)?.id ?? null,
    headTurnId: turns.at(-1)?.id ?? null,
    turns,
    before: null,
    skippedUnreadable: 0,
    ...overrides,
  };
}

test("hour tone solves AA contrast for every hour in Dark and Light and theme preferences parse", () => {
  for (const mode of ["dark", "light"]) {
    const bgs = new Set();
    for (const hour of ["morning", "afternoon", "evening", "night"]) {
      const tone = deriveHourTone(mode, hour);
      assert.equal(tone.hour, hour);
      assert.ok(tone.audit.ink >= 7, `${mode} ${hour} ink ${tone.audit.ink}`);
      assert.ok(tone.audit.soft >= 5, `${mode} ${hour} soft ${tone.audit.soft}`);
      assert.ok(tone.audit.faint >= 4.5, `${mode} ${hour} faint ${tone.audit.faint}`);
      assert.ok(tone.audit.accent >= 4.6, `${mode} ${hour} accent ${tone.audit.accent}`);
      assert.ok(tone.audit.voices >= 5.3, `${mode} ${hour} voices ${tone.audit.voices}`);
      bgs.add(tone.vars["--bg"]);
      const onAmber = contrastRatio(hexToRgb(tone.vars["--on-amber"]), hexToRgb(tone.vars["--amber"]));
      assert.ok(onAmber >= 4.5, `on-amber contrast ${onAmber} for ${mode} ${hour}`);
      assert.ok(tone.vars["--wash-a"].startsWith("rgba("), "hour cloud wash present");
    }
    assert.ok(bgs.size >= 4, `${mode} page tone moves across all four hours`);
  }
  assert.equal(parseThemePreference("light"), "light");
  assert.equal(parseThemePreference("auto"), "auto");
  assert.equal(parseThemePreference("sepia"), "dark");
  assert.equal(parseThemePreference(null), "dark");
  assert.equal(resolveThemeMode("auto", true), "light");
  assert.equal(resolveThemeMode("auto", false), "dark");
  assert.equal(resolveThemeMode("light", false), "light");
});

test("chapter pages and rail follow loaded reader chapters and never show later chapters", () => {
  const t1 = rt({ id: "t1", storyPoint: 1 });
  const t2 = rt({
    id: "t2",
    storyPoint: 2,
    chapterEnd: 1,
    chapterCard: {
      chapter: 1,
      story: 1,
      storyChapter: 1,
      storyEnd: false,
      title: "Story 1 ? Chapter 1",
      recaps: ["Ended one."],
      choice: null,
    },
    story: { number: 1, chapter: 2, chapters: 3, ended: false },
  });
  const t3 = rt({ id: "t3", storyPoint: 3, story: { number: 1, chapter: 2, chapters: 3, ended: false } });
  const t4 = rt({
    id: "t4",
    storyPoint: 4,
    chapterEnd: 2,
    chapterCard: {
      chapter: 2,
      story: 1,
      storyChapter: 2,
      storyEnd: true,
      title: "Story 1 ? Chapter 2",
      recaps: ["Story ended."],
      choice: "Go east",
    },
    story: { number: 1, chapter: 2, chapters: 2, ended: true },
  });
  const t5 = rt({ id: "t5", storyPoint: 5, story: { number: 2, chapter: 1, chapters: 2, ended: false } });
  // chunks are stored newest-first; the first chunk holds t5..t3 and an older chunk t2..t1.
  const chunks = [
    pageChunk([t3, t4, t5], { tipTurnId: "t5", headTurnId: "t5", before: "t3" }),
    pageChunk([t1, t2], { tipTurnId: "t5", before: null }),
  ];
  assert.deepEqual(
    flattenReaderChunks(chunks).map((t) => t.id),
    ["t1", "t2", "t3", "t4", "t5"],
  );
  const pages = buildChapterPages(chunks);
  assert.deepEqual(
    pages.map((p) => p.key),
    ["1:1", "1:2", "2:1"],
  );
  assert.deepEqual(
    pages[0].turns.map((t) => t.id),
    ["t1", "t2"],
    "chapter-ending turn belongs to the chapter it ends",
  );
  assert.equal(pages[0].chapterCard.title, "Story 1 ? Chapter 1");
  assert.equal(pages[1].storyEnd, true);

  const liveRail = buildRailModel(pages, null);
  assert.deepEqual(
    liveRail.stories.map((s) => s.label),
    ["Story 1", "Story 2"],
  );
  assert.deepEqual(
    liveRail.stories[0].chapters.map((c) => c.label),
    ["Chapter 1", "Chapter 2"],
  );
  assert.equal(liveRail.onEarlierPage, false);

  const earlyRail = buildRailModel(pages, "1:1");
  assert.deepEqual(
    earlyRail.stories.map((s) => s.label),
    ["Story 1"],
  );
  assert.deepEqual(
    earlyRail.stories[0].chapters.map((c) => c.label),
    ["Chapter 1"],
  );
  assert.equal(earlyRail.onEarlierPage, true);

  assert.equal(
    chapterAdvanceAnnouncement({ story: 1, chapter: 2, key: "1:2" }, { story: 1, chapter: 1, key: "1:1" }),
    "Chapter 2.",
  );
  assert.equal(
    chapterAdvanceAnnouncement({ story: 2, chapter: 1, key: "2:1" }, { story: 1, chapter: 2, key: "1:2" }),
    "Story 2, Chapter 1.",
  );
  assert.equal(
    chapterAdvanceAnnouncement({ story: 1, chapter: 1, key: "1:1" }, { story: 1, chapter: 1, key: "1:1" }),
    null,
  );
  assert.equal(pageNavigationAnnouncement(pages[1], { reducedMotion: true }), "Story 1, Chapter 2.");
  assert.match(pageNavigationAnnouncement(pages[0], { toLive: true, reducedMotion: true }), /Chapter 1/);
});

test("Due line derives from current reader data and clears once shown", () => {
  const fact = {
    id: "fact:1",
    text: "Pay the ferryman",
    kind: "debt",
    due: { day: 2, part: "morning" },
    dueShownStoryPoint: null,
  };
  const withDue = rt({ hereNow: { people: [], quests: [], learned: [fact], carrying: [] } });
  assert.match(readerDueLine(withDue), /Pay the ferryman/);
  const shown = rt({
    hereNow: {
      people: [],
      quests: [],
      learned: [{ ...fact, dueShownStoryPoint: 8 }],
      carrying: [],
    },
  });
  assert.equal(readerDueLine(shown), null);
});

test("check presentations and band classes cover every band, forced rules, and hide onMiss before dice land", () => {
  assert.equal(rollBandClass("critical_success"), "is-success is-crit");
  assert.equal(rollBandClass("success"), "is-success");
  assert.equal(rollBandClass("miss"), "is-miss");
  assert.equal(rollBandClass("critical_miss"), "is-miss is-critmiss");

  const baseOffer = {
    id: "check:1",
    tier: "risky",
    baseTier: "risky",
    edge: null,
    stake: "Cross the chain.",
    onMiss: "MISS_OUTCOME_SENTINEL_DO_NOT_SHOW",
    backOff: "allowed",
    onBackOff: "Lose the mooring rope.",
    percent: { success: 50, miss: 50 },
  };
  const pending = pendingCheckPresentation(baseOffer);
  assert.equal(pending.backOffAllowed, true);
  assert.equal(pending.backOffCostText, "Lose the mooring rope.");
  assert.equal(
    JSON.stringify(pending).includes("MISS_OUTCOME_SENTINEL_DO_NOT_SHOW"),
    false,
    "onMiss never enters pending model",
  );

  const forced = pendingCheckPresentation({ ...baseOffer, backOff: "none", onBackOff: undefined });
  assert.equal(forced.backOffAllowed, false);
  assert.equal(forced.backOffCostText, null);
  assert.equal(forced.backOffNoticeText, FORCED_BACK_OFF_COST_TEXT);
  assert.equal(forced.forcedHint, FORCED_ROLL_RULE_TEXT);
  assert.equal(forced.forcedHint.includes("Back off"), false);
});

test("screen, copy, Markdown, and result announcements share the exact stored roll line across all bands", () => {
  const cases = [
    { band: "critical_success", dice: [20], total: 20 },
    { band: "success", dice: [14], total: 14 },
    { band: "miss", dice: [4], total: 4 },
    { band: "critical_miss", dice: [1], total: 1 },
  ];
  for (const item of cases) {
    const offering = rt({
      id: `offer-${item.band}`,
      kind: "act",
      action: { kind: "do", text: "Leap the gap." },
      check: {
        id: `check-${item.band}`,
        tier: "risky",
        baseTier: "risky",
        edge: null,
        stake: "Leap.",
        onMiss: "SECRET_MISS_TEXT",
        backOff: "allowed",
        percent: { success: 50, miss: 50 },
      },
    });
    const rollTurn = rt({
      id: `roll-${item.band}`,
      kind: "roll",
      check: offering.check,
      roll: { checkId: offering.check.id, dice: item.dice, total: item.total, band: item.band },
      prose: `Stored prose after ${item.band}.`,
      speakerLabels: [{ q: 1, label: "Mara" }],
    });
    const all = [offering, rollTurn];
    const formatted = formatReaderTurnRoll(rollTurn, all);
    assert.equal(formatted.band, item.band);
    assert.equal(formatted.dieFace, String(item.dice[0]));

    const plain = turnPlainText(rollTurn, all);
    const md = chapterMarkdown(
      {
        key: "1:1",
        story: 1,
        chapter: 1,
        chapters: 3,
        storyEnd: false,
        turns: [rollTurn],
        chapterCard: null,
      },
      all,
    );
    assert.ok(plain.includes(formatted.line), `plain copy contains exact line for ${item.band}`);
    assert.ok(
      md.split(/\n/u).includes(formatted.line),
      `Markdown has canonical line on its own line for ${item.band}`,
    );
    assert.ok(!plain.includes("SECRET_MISS_TEXT"), "onMiss not in copy");
    assert.ok(!md.includes("SECRET_MISS_TEXT"), "onMiss not in Markdown");
    assert.equal(
      resultAnnouncementForTurn(rollTurn, all),
      formatted.line,
      "announcement uses canonical line",
    );
    assert.ok(plain.includes("Stored prose after"), "real stored prose kept");

    const fullMd = pagesMarkdown(
      [
        {
          key: "1:1",
          story: 1,
          chapter: 1,
          chapters: 3,
          storyEnd: false,
          turns: [rollTurn],
          chapterCard: null,
        },
      ],
      all,
    );
    assert.ok(fullMd.includes(formatted.line));
  }

  const instantOffer = rt({
    id: "inst",
    kind: "act",
    action: { kind: "say", text: "Quick word." },
    check: {
      id: "ci",
      tier: "easy",
      baseTier: "easy",
      edge: null,
      stake: "Quick.",
      onMiss: "HIDDEN_INSTANT_MISS",
      backOff: "allowed",
      percent: { success: 80, miss: 20 },
    },
    roll: { checkId: "ci", dice: [3], total: 3, band: "miss" },
    prose: "The word falls flat.",
  });
  const instPlain = turnPlainText(instantOffer, [instantOffer]);
  const instFormat = formatReaderTurnRoll(instantOffer, [instantOffer]);
  assert.ok(instPlain.includes(instFormat.line));
  assert.ok(instPlain.includes("The word falls flat."));
  assert.ok(!instPlain.includes("HIDDEN_INSTANT_MISS"), "instant miss prose only, never onMiss");

  const forcedInstant = rt({
    ...instantOffer,
    check: { ...instantOffer.check, backOff: "none" },
  });
  assert.equal(formatReaderTurnRoll(forcedInstant, [forcedInstant]).backOffAllowed, false);
});

test("speaker paragraph segmentation preserves text, italics, and label position", () => {
  const prose = 'She said, "Stay *put* now," then left. Later, “Two words” followed.';
  const paragraphs = labelledStoryParagraphs(prose, [1]).map((p) => p.pieces);
  const out = segmentParagraphQuotes(paragraphs)[0];
  assert.equal(
    out.map((p) => p.text).join(""),
    'She said, "Stay put now," then left. Later, “Two words” followed.',
  );
  const labelPiece = out.find((p) => p.labelAfterQ === 1);
  assert.ok(labelPiece);
  assert.ok(labelPiece.text.endsWith('"'), "label stays right after closing quote");
  assert.equal(labelPiece.quoted, true);
  const afterLabelIndex = out.indexOf(labelPiece) + 1;
  assert.equal(out[afterLabelIndex].quoted, false, "text after closing quote is unquoted");
  assert.ok(out.some((p) => p.italic && p.quoted && p.text === "put"));
  assert.ok(
    out.some((p) => p.text.includes("Two words") && p.quoted),
    "curly quotes coloured too",
  );
});

test("tab wrap and inert flags cover drawer alone and lightbox above drawer", () => {
  const c = { tag: "container", getClientRects: () => [1] };
  const a = { tag: "a", getClientRects: () => [1] };
  const b = { tag: "b", getClientRects: () => [1] };
  const d = { tag: "d", getClientRects: () => [1] };
  const focusables = [a, b, d];
  assert.equal(tabWrapTarget(focusables, d, true, false, c), a);
  assert.equal(tabWrapTarget(focusables, a, true, true, c), d);
  assert.equal(tabWrapTarget(focusables, b, true, false, c), null);
  assert.equal(tabWrapTarget(focusables, null, false, false, c), a);
  assert.equal(tabWrapTarget(focusables, null, false, true, c), d);
  assert.equal(tabWrapTarget([], null, false, false, c), c);

  assert.deepEqual(overlayInertFlags([]), { backgroundInert: false, drawerInert: false, top: null });
  assert.deepEqual(overlayInertFlags(["drawer"]), {
    backgroundInert: true,
    drawerInert: false,
    top: "drawer",
  });
  assert.deepEqual(overlayInertFlags(["drawer", "lightbox"]), {
    backgroundInert: true,
    drawerInert: true,
    top: "lightbox",
  });
});

test("d20 models show stored die on settled results and never show a number before rolling", () => {
  const labels = d20FaceLabels();
  assert.equal(labels.length, 20);
  assert.deepEqual(
    [...labels].sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i + 1),
  );
  const settled = settledDieModel("14");
  assert.equal(settled.polygons.length, 20);
  assert.equal(settled.text.label, "14");
  assert.equal(idleDieModel().text, null, "pre-roll die has no invented number");
  assert.equal(spinDieModel(0.5).polygons.length, 20);
});

test("parseReaderPage validates speakerLabels and defaults them when omitted", () => {
  const without = parseReaderPage(wellFormedPage());
  assert.ok(without);
  assert.deepEqual(without.turns[0].speakerLabels, []);

  const withLabels = parseReaderPage(
    wellFormedPage({
      turns: [wellFormedTurn({ speakerLabels: [{ q: 1, label: "Mara" }] })],
    }),
  );
  assert.ok(withLabels);
  assert.deepEqual(withLabels.turns[0].speakerLabels, [{ q: 1, label: "Mara" }]);

  const bad = parseReaderPage(
    wellFormedPage({ turns: [wellFormedTurn({ speakerLabels: [{ q: 0, label: "" }] })] }),
  );
  assert.equal(bad, null);
});

test("play styles scale font sizes with root rem and never dim turn opacity", () => {
  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(PLAY_STYLES), false, "no fixed px font-size in play styles");
  assert.equal(/font:\s*[^;{}]*\dpx/u.test(PLAY_STYLES), false, "no fixed px font shorthand in play styles");
  assert.equal(
    /\.play-ui \.turn\s*\{[^}]*opacity/u.test(PLAY_STYLES),
    false,
    "turn blocks never set opacity",
  );
  assert.equal(PLAY_STYLES.includes("opacity: .84"), false, "no .84 opacity dimming anywhere");
  assert.ok(PLAY_STYLES.includes("min-height: 0;"), "layout uses min-height 0");
  assert.equal(PLAY_STYLES.includes("min-height: 540px"), false, "fixed 540px layout floor removed");
  assert.equal(PLAY_STYLES.includes(".check-action-line"), false, "removed check action CSS gone");
  assert.equal(PLAY_STYLES.includes(".check-meta-row"), false, "removed check meta row CSS gone");
  assert.ok(
    PLAY_STYLES.includes(".play-ui .check-actions-row.is-forced .roll-cta { flex: 0 1 19rem;"),
    "desktop forced Roll CTA has bounded rem width",
  );
  assert.ok(
    PLAY_STYLES.includes(".play-ui .dock.phone-bar .composer-region"),
    "phone bar CSS trades composer height deliberately",
  );
  assert.ok(
    PLAY_STYLES.includes(".play-ui .dock.phone-bar .dock-strip"),
    "phone bar CSS shows the Write strip",
  );
});

test("reader head currency tracks loaded tip separately from current head", () => {
  const ready = readerHeadTipReady({
    loadedTipTurnId: "turn:5",
    headTurnId: "turn:5",
    loadedTurnCount: 5,
    loading: false,
    errorPresent: false,
  });
  assert.equal(ready, true);
  // Head advanced (or correction committed) before reader GET completes.
  assert.equal(
    readerHeadTipReady({
      loadedTipTurnId: "turn:5",
      headTurnId: "turn:6",
      loadedTurnCount: 5,
      loading: false,
      errorPresent: false,
    }),
    false,
    "old chunks tip mismatch blocks live actions even when head refresh flag is false",
  );
  assert.equal(
    readerHeadTipReady({
      loadedTipTurnId: "turn:5",
      headTurnId: "turn:5",
      loadedTurnCount: 5,
      loading: true,
      errorPresent: false,
    }),
    false,
    "loading refresh blocks live actions",
  );
  assert.equal(
    readerHeadTipReady({
      loadedTipTurnId: "turn:5",
      headTurnId: "turn:5",
      loadedTurnCount: 5,
      loading: false,
      errorPresent: true,
    }),
    false,
    "failed refresh blocks live actions on cached chunks",
  );
  assert.equal(
    readerHeadTipReady({
      loadedTipTurnId: null,
      headTurnId: "turn:5",
      loadedTurnCount: 0,
      loading: false,
      errorPresent: true,
    }),
    false,
    "initial failure has no live tip",
  );
});

test("earlier-page append requires current epoch tip identity and matching before cursor", () => {
  const newest = rt({ id: "turn:9" });
  const second = rt({ id: "turn:8" });
  const oldestLoaded = rt({ id: "turn:7" });
  const current = [
    wellFormedPage({ tipTurnId: "turn:9", headTurnId: "turn:9", before: "turn:7", turns: [newest, second] }),
  ];
  const goodPage = wellFormedPage({
    tipTurnId: "turn:9",
    headTurnId: "turn:9",
    before: null,
    turns: [oldestLoaded],
  });
  const appended = appendEarlierChunk(current, goodPage, "turn:7", "turn:9");
  assert.equal(appended.length, 2);
  assert.equal(current.length, 1, "input chunk array not mutated");
  assert.equal(appendEarlierChunk(appended, goodPage, null, "turn:9"), appended, "null cursor never appends");

  // Tip mismatch rejected.
  assert.equal(
    canAppendEarlierChunk(current, { ...goodPage, tipTurnId: "turn:4" }, "turn:7", "turn:9"),
    false,
    "wrong response tip rejected",
  );
  // Head refresh replaced chunks with a new chain while earlier request was in flight:
  // previous oldest cursor changed (or head tip changed), so old response cannot append.
  const replacedChain = [
    wellFormedPage({
      tipTurnId: "turn:12",
      headTurnId: "turn:12",
      before: "turn:11",
      turns: [rt({ id: "turn:12" })],
    }),
  ];
  assert.equal(
    canAppendEarlierChunk(replacedChain, goodPage, "turn:7", "turn:9"),
    false,
    "stale before cursor no longer matches replaced chunks",
  );
  assert.equal(
    canAppendEarlierChunk(replacedChain, { ...goodPage, before: null }, "turn:7", "turn:12"),
    false,
    "old response tip also rejected against new expected tip",
  );
  // Duplicate page already loaded rejected.
  assert.equal(
    canAppendEarlierChunk(appended, goodPage, "turn:7", "turn:9"),
    false,
    "already-loaded page rejected",
  );
});

test("correction head live-current projection updates current UI fields and leaves base turn immutable", () => {
  const base = rt({
    id: "turn:story",
    kind: "act",
    action: { kind: "do", text: "Cross to the quay." },
    prose: 'Mara said, "Stay on the quay." Rain fell.',
    scene: { location: "Old quay", presentIds: ["npc:1"], time: { day: 1, part: "morning" } },
    hereNow: {
      people: [{ id: "npc:1", known: true, name: "Mara Quell", label: "Mara Quell", notes: [] }],
      quests: [],
      learned: [],
      carrying: [],
    },
    speakerLabels: [{ q: 1, label: "Mara Quell" }],
  });
  const snapshotBase = {
    id: "turn:correction",
    kind: "correction",
    parentId: base.id,
    storyPoint: 4,
    stateAfter: {
      npcs: [
        {
          id: "npc:2",
          name: "Bram Ostrin",
          knownToPlayer: true,
          status: "active",
          role: "Ferryman",
          appearance: "Oilskin coat",
        },
        { id: "npc:1", name: "Mara Quell", knownToPlayer: true, status: "active" },
      ],
      presentIdsUnused: undefined,
      quests: [
        {
          id: "quest:1",
          title: "Hold the lantern",
          kind: "main",
          status: "active",
          objective: "Keep the light burning.",
          due: { day: 2, part: "evening" },
          dueShownStoryPoint: null,
        },
      ],
      facts: [
        {
          id: "fact:1",
          text: "The lamp oil is low",
          kind: "clue",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      scene: {
        location: "Lantern pier",
        presentIds: ["npc:2"],
        time: { day: 2, part: "night" },
      },
      story: { number: 1, chapter: 2, chapters: 3, ended: false },
    },
  };
  const projected = liveCurrentReaderProjection(base, snapshotBase);
  assert.ok(projected);
  assert.equal(projected.id, "turn:correction");
  assert.equal(projected.scene.location, "Lantern pier");
  assert.equal(projected.scene.time.part, "night");
  assert.equal(projected.story.chapter, 2);
  assert.deepEqual(
    projected.hereNow.people.map((p) => p.label),
    ["Bram Ostrin"],
  );
  assert.ok(readerDueLine(projected).includes("Hold the lantern"), "due line reflects corrected quest due");
  assert.equal(base.scene.location, "Old quay", "base historical turn scene untouched");
  assert.deepEqual(
    base.hereNow.people.map((p) => p.id),
    ["npc:1"],
    "base historical hereNow untouched",
  );

  // Historical copy still uses its own immutable turn data, not the projection.
  const baseCopy = turnPlainText(base, [base]);
  assert.ok(baseCopy.includes("Old quay"));
  assert.ok(!baseCopy.includes("Lantern pier"));

  // Non-correction head equal to base returns base unchanged.
  const sameHead = liveCurrentReaderProjection(base, {
    ...snapshotBase,
    id: base.id,
    kind: "act",
  });
  assert.equal(sameHead, base);

  // Unknown present person stays name-free in projected Here & Now.
  const unknownProjected = liveCurrentReaderProjection(base, {
    ...snapshotBase,
    stateAfter: {
      ...snapshotBase.stateAfter,
      npcs: [{ id: "npc:9", name: "Secret Name", knownToPlayer: false, status: "active", role: "Stranger" }],
      scene: { location: "Lantern pier", presentIds: ["npc:9"], time: { day: 2, part: "night" } },
    },
  });
  assert.equal(unknownProjected.hereNow.people[0].known, false);
  assert.equal(unknownProjected.hereNow.people[0].label, "Stranger");
  assert.ok(!JSON.stringify(unknownProjected.hereNow.people[0]).includes("Secret Name"));

  // Non-correction mismatch never projects new head state onto cached base story row.
  for (const options of [undefined, { tipConfirmedCurrent: false }, { tipConfirmedCurrent: true }]) {
    const mismatchAct = liveCurrentReaderProjection(
      base,
      {
        ...snapshotBase,
        id: "turn:new-act",
        kind: "act",
        parentId: base.id,
      },
      options,
    );
    assert.equal(mismatchAct, base, `non-correction mismatch returns base (${JSON.stringify(options)})`);
    assert.equal(mismatchAct.scene.location, "Old quay");
    assert.equal(mismatchAct.scene.time.part, "morning");
  }

  // Correction with a different parent projects only once tip is confirmed current.
  const unrelatedCorrection = {
    ...snapshotBase,
    id: "turn:other-correction",
    parentId: "turn:some-other-base",
  };
  assert.equal(liveCurrentReaderProjection(base, unrelatedCorrection), base);
  assert.equal(liveCurrentReaderProjection(base, unrelatedCorrection, { tipConfirmedCurrent: false }), base);
  const confirmedUnrelated = liveCurrentReaderProjection(base, unrelatedCorrection, {
    tipConfirmedCurrent: true,
  });
  assert.equal(confirmedUnrelated.id, "turn:other-correction");
  assert.equal(confirmedUnrelated.scene.location, "Lantern pier");

  // Correction directly naming the displayed base parent projects immediately even while tip unconfirmed.
  const directUnconfirmed = liveCurrentReaderProjection(
    base,
    { ...snapshotBase, parentId: base.id },
    { tipConfirmedCurrent: false },
  );
  assert.equal(directUnconfirmed.id, "turn:correction");
  assert.equal(directUnconfirmed.scene.location, "Lantern pier");
});

test("cached non-head speaker labels gate static rendering and copy/Markdown on current enabled state", () => {
  const quoted = 'Mara said, "Hold the lamp." Then the wind rose.';
  const cachedOlder = rt({
    id: "turn:older",
    prose: quoted,
    speakerLabels: [{ q: 1, label: "Mara Quell" }],
  });
  const cachedHead = rt({
    id: "turn:head",
    kind: "act",
    action: { kind: "do", text: "Bar the door." },
    prose: 'Bram answered, "Aye."',
    speakerLabels: [{ q: 1, label: "Bram Ostrin" }],
  });
  const cachedChunks = [wellFormedPage({ turns: [cachedOlder, cachedHead] })];

  const onChunks = chunksWithSpeakerLabels(cachedChunks, true);
  const offChunks = chunksWithSpeakerLabels(cachedChunks, false);
  assert.equal(onChunks[0].turns[0], cachedOlder, "On keeps cached turn objects untouched");
  assert.equal(offChunks[0].turns[0].speakerLabels.length, 0);
  assert.equal(cachedChunks[0].turns[0].speakerLabels.length, 1, "original cache never mutated by Off gate");

  const onOlder = onChunks[0].turns[0];
  const offOlder = offChunks[0].turns[0];
  assert.ok(turnPlainText(onOlder, onChunks[0].turns).includes("(Mara Quell)"), "On copy includes label");
  assert.equal(offOlder.speakerLabels.length, 0);
  assert.ok(
    !turnPlainText(offOlder, offChunks[0].turns).includes("(Mara Quell)"),
    "Off copy drops cached label",
  );

  const plainBaseline = rt({ id: "turn:older", prose: quoted, speakerLabels: [] });
  assert.equal(
    turnPlainText(offOlder, offChunks[0].turns),
    turnPlainText(plainBaseline, [plainBaseline]),
    "Off copy is byte-identical to unlabelled copy",
  );

  const onPage = buildChapterPages(onChunks)[0];
  const offPage = buildChapterPages(offChunks)[0];
  assert.ok(chapterMarkdown(onPage, onChunks[0].turns).includes("(Mara Quell)"));
  assert.ok(!chapterMarkdown(offPage, offChunks[0].turns).includes("(Mara Quell)"));
  assert.ok(pagesMarkdown([onPage], onChunks[0].turns).includes("(Bram Ostrin)"));
  assert.ok(!pagesMarkdown([offPage], offChunks[0].turns).includes("(Bram Ostrin)"));

  // Switching back On on the SAME cache shows labels again without losing cache rows.
  const backOn = chunksWithSpeakerLabels(cachedChunks, true);
  assert.equal(backOn[0].turns[0].speakerLabels[0].label, "Mara Quell");
});

test("page return bar renders only for a real earlier page with a live page present", () => {
  const live = buildChapterPages([
    wellFormedPage({
      turns: [rt({ id: "turn:5", story: { number: 1, chapter: 2, chapters: 3, ended: false } })],
    }),
  ])[0];
  const earlier = buildChapterPages([
    wellFormedPage({
      tipTurnId: "turn:2",
      turns: [rt({ id: "turn:2", story: { number: 1, chapter: 1, chapters: 3, ended: false } })],
    }),
  ])[0];
  assert.equal(showPageReturnBar(null, live), false, "no page while loading or failed");
  assert.equal(showPageReturnBar(earlier, null), false, "no live page present");
  assert.equal(showPageReturnBar(live, live), false, "live page selected is not an earlier page");
  assert.equal(showPageReturnBar(earlier, live), true, "real earlier page with live page shows return bar");
});
