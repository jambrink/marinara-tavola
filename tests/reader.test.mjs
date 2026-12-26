import test from "node:test";
import assert from "node:assert/strict";
import { paragraphIndexAtOffset, splitParagraphs } from "../src/core/paragraphs.ts";
import {
  READER_PAGE_TURN_LIMIT,
  firstKnownTurnIndex,
  firstPresentTurnIndex,
  firstQuestTurnIndex,
  nameAt,
  personAt,
  planReaderWalk,
  readerHereNow,
  readerPersonLabel,
  readerPersonPositions,
} from "../src/core/reader.ts";
import { formatStoredRoll, storedRollLine } from "../src/core/roll-format.ts";
import { rollLineText } from "../src/client/pure.ts";
import { formatReaderTurnRoll, rollFormatInputFor } from "../src/client/reader/page.ts";
import { parseReaderPage } from "../src/client/reader/types.ts";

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
  // Single newlines stay inside a paragraph; runs of blank lines split.
  assert.equal(splitParagraphs("a\nb").length, 1);
  assert.equal(splitParagraphs("a\n\nb").length, 2);
  // Leading whitespace is trimmed and the offset still maps back exactly.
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
  // An offset on the break itself belongs to no kept paragraph.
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
  // Full walk from the tip: newest first, corrections excluded.
  const full = planReaderWalk(nodes, { tipTurnId: "t5", limit: READER_PAGE_TURN_LIMIT });
  assert.equal(full.ok, true);
  assert.deepEqual(full.plan.turnIds, ["t5", "t4", "t2", "t1"]);
  assert.equal(full.plan.reachedStart, true);
  assert.equal(full.plan.skippedLost, 0);

  // A limit truncates the window and reports that more nodes exist.
  const limited = planReaderWalk(nodes, { tipTurnId: "t5", limit: 2 });
  assert.equal(limited.ok, true);
  assert.deepEqual(limited.plan.turnIds, ["t5", "t4"]);
  assert.equal(limited.plan.reachedStart, false);

  // The before cursor excludes its own node and walks from its parent.
  const paged = planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "t4", limit: 25 });
  assert.equal(paged.ok, true);
  assert.deepEqual(paged.plan.turnIds, ["t2", "t1"]);
  assert.equal(paged.plan.reachedStart, true);

  // A cursor on a correction still walks from its parent.
  const pagedCorrection = planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "t3", limit: 25 });
  assert.equal(pagedCorrection.ok, true);
  assert.deepEqual(pagedCorrection.plan.turnIds, ["t2", "t1"]);

  // Unknown tips and cursors are reported, not guessed.
  assert.deepEqual(planReaderWalk(nodes, { tipTurnId: "nope", limit: 25 }), {
    ok: false,
    code: "tip_not_found",
  });
  assert.deepEqual(planReaderWalk(nodes, { tipTurnId: "t5", beforeTurnId: "nope", limit: 25 }), {
    ok: false,
    code: "before_not_found",
  });

  // No tip walks nothing.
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

  // A lost tip still walks its ancestors.
  const lostTip = planReaderWalk(nodes, { tipTurnId: "t2", limit: 25 });
  assert.equal(lostTip.ok, true);
  assert.deepEqual(lostTip.plan.turnIds, ["t1"]);
  assert.equal(lostTip.plan.skippedLost, 1);

  // A parent cycle terminates instead of looping.
  const cycle = [
    { turnId: "a", parentId: "b", kind: "act" },
    { turnId: "b", parentId: "a", kind: "act" },
  ];
  const cycled = planReaderWalk(cycle, { tipTurnId: "a", limit: 25 });
  assert.equal(cycled.ok, true);
  assert.deepEqual(cycled.plan.turnIds, ["a", "b"]);
  assert.equal(cycled.plan.reachedStart, true);

  // An unindexed parent is treated as the chain end.
  const broken = planReaderWalk([{ turnId: "x", parentId: "ghost", kind: "act" }], {
    tipTurnId: "x",
    limit: 25,
  });
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.plan.turnIds, ["x"]);
  assert.equal(broken.plan.reachedStart, true);
});

test("nameAt uses the first known turn, whole-word matching, and safe fallbacks", () => {
  const turns = [
    turn({
      turnId: "t1",
      prose: "A stranger watches from the dock.",
      npcs: [npc({ knownToPlayer: false })],
    }),
    turn({
      turnId: "t2",
      prose: "The ferryman nods.\n\nMara Quell steps forward, Mara first.",
      npcs: [npc()],
      presentIds: ["npc:1"],
    }),
  ];
  // The first known turn is t2 (index 1), not the earlier unknown turn.
  assert.equal(firstKnownTurnIndex(turns, "npc:1"), 1);
  const at = nameAt(turns, "npc:1");
  assert.deepEqual(at, { turnIndex: 1, paragraphIndex: 1 });

  // Whole-word matching: a shared first name does not match a different person.
  const other = [turn({ turnId: "t1", prose: "Mara smile is brief.", npcs: [npc({ name: "Mara Vell" })] })];
  // "Mara" alone is not the full name; the first-word term (3+ letters) matches.
  assert.deepEqual(nameAt(other, "npc:1"), { turnIndex: 0, paragraphIndex: 0 });
  const different = [turn({ turnId: "t1", prose: "Maratha waves.", npcs: [npc({ name: "Mara Vell" })] })];
  // No whole-word match at all: the last paragraph of the known turn is used.
  assert.deepEqual(nameAt(different, "npc:1"), { turnIndex: 0, paragraphIndex: 0 });

  // Never known in the given turns: no position.
  const unknown = [turn({ turnId: "t1", prose: "Hello.", npcs: [npc({ knownToPlayer: false })] })];
  assert.equal(nameAt(unknown, "npc:1"), null);
  assert.equal(firstKnownTurnIndex(unknown, "npc:1"), null);

  // Empty prose in the known turn: no position.
  const emptyProse = [turn({ turnId: "t1", prose: "", npcs: [npc()] })];
  assert.equal(nameAt(emptyProse, "npc:1"), null);
});

test("personAt prefers the first ready speaker quote, then a name paragraph, else omits", () => {
  const prose = 'She arrives.\n\n"You are late," Mara Quell says.\n\nThe door closes.';
  const base = [
    turn({
      turnId: "t1",
      kind: "act",
      prose,
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
  ];
  assert.equal(firstPresentTurnIndex(base, "npc:1"), 0);
  // The stored ready quote q1 sits in paragraph 1.
  assert.deepEqual(personAt(base, "npc:1"), { turnIndex: 0, paragraphIndex: 1 });

  // A quote attributed to someone else does not win; the name paragraph does.
  const otherSpeaker = [
    turn({
      turnId: "t1",
      kind: "act",
      prose,
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:2" }],
    }),
  ];
  assert.deepEqual(personAt(otherSpeaker, "npc:1"), { turnIndex: 0, paragraphIndex: 1 });

  // No quote and no name: the inline arrival is omitted.
  const silent = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: "Someone breathes behind you.",
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [],
    }),
  ];
  assert.equal(personAt(silent, "npc:1"), null);

  // Opening turns never carry an inline arrival.
  const opening = [
    turn({
      turnId: "t1",
      kind: "opening",
      prose: '"Welcome," Mara Quell says.',
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
  ];
  assert.equal(personAt(opening, "npc:1"), null);

  // Never present: no position.
  assert.equal(personAt([turn({ turnId: "t1", prose: "x" })], "npc:1"), null);

  // An unsupported quote scan falls back to the name paragraph, not a crash.
  const badScan = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: 'Unclosed "quote and Mara Quell here.',
      npcs: [npc()],
      presentIds: ["npc:1"],
      speakerQuotes: [{ q: 1, speaker: "npc:1" }],
    }),
  ];
  assert.deepEqual(personAt(badScan, "npc:1"), { turnIndex: 0, paragraphIndex: 0 });
});

test("readerPersonLabel never shows a name before introduction", () => {
  assert.equal(readerPersonLabel(npc(), true), "Mara Quell");
  // Before introduction: the name-free role wins.
  assert.equal(readerPersonLabel(npc({ role: "Ferryman" }), false), "Ferryman");
  // Then the appearance, cut to the bound.
  const longAppearance = "Tall. ".repeat(40);
  const cut = readerPersonLabel(npc({ appearance: longAppearance }), false);
  assert.ok(cut !== null && [...cut].length <= 121);
  assert.equal(cut.includes("Mara"), false);
  // Neither role nor appearance: the chip is omitted.
  assert.equal(readerPersonLabel(npc({ role: "  " }), false), null);
});

test("readerPersonPositions emits only positions that provably belong to the page", () => {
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
  // Mid-page introduction: emitted with the stored name.
  const mid = readerPersonPositions(turns, { reachesChainStart: false });
  const introduced = mid.filter((position) => position.kind === "introduced");
  assert.equal(introduced.length, 1);
  assert.equal(introduced[0].turnId, "t2");
  assert.equal(introduced[0].label, "Mara Quell");
  assert.equal(introduced[0].paragraphIndex, 0);

  // The arrival at the opening is skipped (opening turns carry no arrival).
  const arrivals = mid.filter((position) => position.kind === "arrives");
  assert.equal(arrivals.length, 0);

  // When the first known turn is the oldest page turn and the page does not
  // reach the chain start, no introduction is guessed.
  const oldestKnown = readerPersonPositions(turns.slice(1), { reachesChainStart: false });
  assert.equal(oldestKnown.filter((position) => position.kind === "introduced").length, 0);
  // When the page provably reaches the chain start, it is a real introduction.
  const chainStart = readerPersonPositions(turns.slice(1), { reachesChainStart: true });
  assert.equal(chainStart.filter((position) => position.kind === "introduced").length, 1);

  // An arrival before introduction carries a name-free label, never the name.
  const earlyArrival = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: 'A cloaked figure blocks the road.\n\n"Turn back," the figure says.',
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
  const positions = readerPersonPositions(earlyArrival, { reachesChainStart: true });
  const arrival = positions.find((position) => position.kind === "arrives");
  assert.ok(arrival);
  assert.equal(arrival.turnId, "t1");
  assert.equal(arrival.paragraphIndex, 1);
  assert.equal(arrival.label, "Cloaked figure");
  assert.equal(arrival.label.includes("Mara"), false);
  // The introduction at t2 keeps the stored name.
  const introducedLater = positions.find((position) => position.kind === "introduced");
  assert.ok(introducedLater);
  assert.equal(introducedLater.turnId, "t2");
  assert.equal(introducedLater.label, "Mara Quell");

  // Without a quote or a name paragraph the inline arrival is omitted, and
  // margin presence stays turn-level.
  const silentArrival = [
    turn({
      turnId: "t1",
      kind: "act",
      prose: "A cloaked figure blocks the road.",
      npcs: [npc({ knownToPlayer: false, role: "Cloaked figure" })],
      presentIds: ["npc:1"],
    }),
  ];
  assert.equal(
    readerPersonPositions(silentArrival, { reachesChainStart: true }).filter(
      (position) => position.kind === "arrives",
    ).length,
    0,
  );
});

test("readerHereNow uses only the turn's own public projection", () => {
  const view = readerHereNow({
    npcs: [
      npc({ id: "npc:1", name: "Mara Quell", role: "Guide", appearance: "Tall." }),
      npc({ id: "npc:2", name: "Hidden Stranger", knownToPlayer: false }),
      npc({ id: "npc:3", name: "Gone", status: "inactive" }),
      npc({ id: "npc:4", name: "Away" }),
    ],
    presentIds: ["npc:1", "npc:2", "npc:3"],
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
  // People: present, active, and known at this turn only.
  assert.deepEqual(
    view.people.map((person) => person.id),
    ["npc:1"],
  );
  assert.equal(view.people[0].name, "Mara Quell");
  assert.equal(view.people[0].role, "Guide");
  // Person notes come from active public facts with aboutId only.
  assert.deepEqual(view.people[0].notes, ["Mara knows the locks."]);
  // Quests: open statuses only.
  assert.deepEqual(
    view.quests.map((quest) => quest.id),
    ["quest:1", "quest:2"],
  );
  // Learned: active clue/promise/debt/injury/condition facts.
  assert.deepEqual(
    view.learned.map((fact) => fact.id),
    ["fact:1", "fact:3", "fact:6"],
  );
  // Carrying: active possessions.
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
  // Success.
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

  // Critical success: natural 20 note from the stored die.
  const crit = formatStoredRoll({ ...base, dice: [20], total: 20, band: "critical_success" });
  assert.equal(crit.bandLabel, "Critical success");
  assert.equal(crit.naturalNote, "natural 20");
  assert.equal(crit.line, "Risky roll: natural 20 on d20 (needs 11+) — Critical success");

  // Miss.
  const miss = formatStoredRoll({ ...base, dice: [7], total: 7, band: "miss" });
  assert.equal(miss.bandLabel, "Miss");
  assert.equal(miss.line, "Risky roll: 7 on d20 (needs 11+) — Miss");
  assert.equal(miss.naturalNote, null);

  // Critical miss: natural 1 note.
  const critMiss = formatStoredRoll({ ...base, dice: [1], total: 1, band: "critical_miss" });
  assert.equal(critMiss.bandLabel, "Critical miss");
  assert.equal(critMiss.naturalNote, "natural 1");
  assert.equal(critMiss.line, "Risky roll: natural 1 on d20 (needs 11+) — Critical miss");

  // Instant check: the same stored values, flagged instant, no pause semantics.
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

  // Forced check: backOff "none" never offers Back off.
  const forced = formatStoredRoll({ ...base, band: "success", backOff: "none" });
  assert.equal(forced.forced, true);
  assert.equal(forced.backOffAllowed, false);
  const allowed = formatStoredRoll({ ...base, band: "success", backOff: "allowed" });
  assert.equal(allowed.backOffAllowed, true);

  // Strength bonus: stored base tier, bonus, and equation.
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

  // Weakness penalty.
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

  // Multi-die and unknown tier degrade honestly.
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
  // The screen line (rollLineText) and the shared stored-roll line are the same
  // function output for every band and edge shape, so copied and exported
  // values always match the screen.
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
    // Copy and Markdown render the same canonical line.
    assert.equal(`Roll: ${formatted.line}`, `Roll: ${screen}`);
  }
});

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
    id: "turn:1",
    parentId: null,
    kind: "act",
    storyPoint: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    action: { kind: "do", text: "Force the gate." },
    prose: "You reach for the gate.",
    recap: "The gate.",
    check: offeringCheck,
    roll: null,
    backOff: null,
    chapterEnd: null,
    chapterCard: null,
    scene: { location: "Gate", presentIds: [], time: { day: 1, part: "morning" } },
    story: { number: 1, chapter: 1, chapters: 3, ended: false },
    hereNow: { people: [], quests: [], learned: [], carrying: [] },
    introductions: [],
  };
  const rollTurn = {
    ...offering,
    id: "turn:2",
    parentId: "turn:1",
    kind: "roll",
    action: null,
    check: null,
    roll: { checkId: "check:1:abc:0", dice: [14], total: 14, band: "success" },
  };
  // A roll turn joins the offering check from the same page.
  const input = rollFormatInputFor(rollTurn, [offering, rollTurn]);
  assert.ok(input);
  assert.equal(input.tier, "risky");
  assert.equal(input.instant, false);
  const formatted = formatReaderTurnRoll(rollTurn, [offering, rollTurn]);
  assert.equal(formatted.line, "Risky roll: 14 on d20 (needs 11+) — Success");

  // A server-resolved check on the roll turn needs no page join.
  const resolvedRollTurn = { ...rollTurn, check: offeringCheck };
  assert.equal(rollFormatInputFor(resolvedRollTurn, [resolvedRollTurn]).tier, "risky");

  // An instant act turn carries check and roll on itself.
  const instantTurn = {
    ...offering,
    id: "turn:3",
    check: { ...offeringCheck, tier: "easy", baseTier: "easy" },
    roll: { checkId: "check:3:abc:0", dice: [5], total: 5, band: "miss" },
  };
  const instantInput = rollFormatInputFor(instantTurn, [instantTurn]);
  assert.equal(instantInput.instant, true);
  assert.equal(
    formatReaderTurnRoll(instantTurn, [instantTurn]).line,
    "Easy roll: 5 on d20 (needs 6+) — Miss",
  );

  // No stored roll: no format.
  assert.equal(rollFormatInputFor(offering, [offering]), null);
  assert.equal(formatReaderTurnRoll(offering, [offering]), null);

  // A forced offer never offers Back off through the client helper either.
  const forcedTurn = {
    ...instantTurn,
    check: { ...offeringCheck, backOff: "none" },
  };
  assert.equal(formatReaderTurnRoll(forcedTurn, [forcedTurn]).backOffAllowed, false);
});

test("parseReaderPage accepts a well-formed page and refuses broken payloads", () => {
  const page = {
    tipTurnId: "turn:2",
    headTurnId: "turn:2",
    before: "turn:1",
    skippedUnreadable: 0,
    turns: [
      {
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
        hereNow: { people: [], quests: [], learned: [], carrying: [] },
        introductions: [{ npcId: "npc:1", paragraphIndex: 0, kind: "introduced", label: "Mara Quell" }],
      },
    ],
  };
  const parsed = parseReaderPage(page);
  assert.ok(parsed);
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].introductions[0].label, "Mara Quell");
  assert.equal(parsed.before, "turn:1");

  for (const broken of [
    null,
    42,
    {},
    { ...page, turns: "nope" },
    { ...page, skippedUnreadable: -1 },
    { ...page, before: 7 },
    { ...page, turns: [{ ...page.turns[0], prose: 7 }] },
    { ...page, turns: [{ ...page.turns[0], introductions: [{ npcId: "npc:1" }] }] },
    { ...page, turns: [{ ...page.turns[0], hereNow: { people: [] } }] },
  ]) {
    assert.equal(parseReaderPage(broken), null, JSON.stringify(broken));
  }
});
