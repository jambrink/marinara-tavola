import test from "node:test";
import assert from "node:assert/strict";
import { CHILD_SAFETY_RULE, estimatePromptTokens } from "../src/core/prompt-base.ts";
import { PROBE_LIMITS, SPEAKER_LABEL_LIMITS } from "../src/core/limits.ts";
import {
  buildSpeakerCandidates,
  buildSpeakerMessages,
  findNameMatchStarts,
  fitSpeakerMessages,
  markProseWithQuoteMarkers,
  parseSpeakerResponse,
  scanQuoteSpans,
  speakerRowsCoverSpans,
  SPEAKER_SYSTEM_OPENING,
  SPEAKER_SYSTEM_TEXT,
} from "../src/core/speaker-labels.ts";

// Existing classifier needles the speaker system opening must stay disjoint
// from (tests/fake-host.mjs callKindOf and the platform classifier).
const EXISTING_OPENINGS = [
  "You decide one thing only",
  "You create a hidden story plan",
  "You revise the hidden live thread set",
  "You begin the next chapter",
  "You write player-safe Story pitch candidates",
  "You help the player prepare",
  "You are the narrator and game master",
  "You read one finished turn",
];

test("speaker scanner numbers straight, curly, and mixed pairs in one source order", () => {
  const straight = scanQuoteSpans('He said "Hello." and left.');
  assert.equal(straight.ok, true);
  assert.deepEqual(
    straight.spans.map((span) => span.q),
    [1],
  );
  assert.equal(
    'He said "Hello." and left.'.slice(straight.spans[0].start, straight.spans[0].end),
    '"Hello."',
  );

  const curly = scanQuoteSpans("He said \u201CHello.\u201D and left.");
  assert.equal(curly.ok, true);
  assert.equal(curly.spans.length, 1);
  assert.equal(
    "He said \u201CHello.\u201D and left.".slice(curly.spans[0].start, curly.spans[0].end),
    "\u201CHello.\u201D",
  );

  // Separate pairs of different styles in one Turn share one numbering.
  const mixed = scanQuoteSpans('"Hi." Then \u201CGoodbye.\u201D and "Again."');
  assert.equal(mixed.ok, true);
  assert.deepEqual(
    mixed.spans.map((span) => span.q),
    [1, 2, 3],
  );
  const prose = '"Hi." Then \u201CGoodbye.\u201D and "Again."';
  assert.deepEqual(
    mixed.spans.map((span) => prose.slice(span.start, span.end)),
    ['"Hi."', "\u201CGoodbye.\u201D", '"Again."'],
  );

  // Separately paragraphed complete pairs number normally.
  const paragraphs = scanQuoteSpans('"One."\n\n"Two."\n\n\u201CThree.\u201D');
  assert.equal(paragraphs.ok, true);
  assert.equal(paragraphs.spans.length, 3);
});

test("speaker scanner ignores apostrophes and single quotes and finds zero quotes", () => {
  const prose = "It\u2019s John\u2019s book. 'single' and \u2018curly single\u2019 quotes. Don\u2019t stop.";
  const result = scanQuoteSpans(prose);
  assert.equal(result.ok, true);
  assert.deepEqual(result.spans, []);
  // The curly apostrophe (U+2019) is not the closing curly double quote (U+201D).
  assert.equal(scanQuoteSpans("It\u2019s fine.").ok, true);
  assert.equal(scanQuoteSpans("Hello\u201D world").ok, false);
});

test("speaker scanner fails closed on unsupported quote layouts", () => {
  const cases = [
    ["cross-style open straight close curly", '"Hello\u201D'],
    ["cross-style open curly close straight", '\u201CHello"'],
    ["stray closing curly", "Hello\u201D world"],
    ["unclosed straight at end", '"Hello world'],
    ["unclosed curly at end", "\u201CHello world"],
    ["newline inside straight span", '"Hello\nworld"'],
    ["newline inside curly span", "\u201CHello\nworld\u201D"],
    ["empty straight pair", '""'],
    ["empty curly pair", "\u201C\u201D"],
    ["nested straight opening", '"outer "inner" end"'],
    ["nested curly opening", "\u201Couter \u201Cinner\u201D end\u201D"],
    ["straight quote inside curly span", '\u201CHe said "hi"\u201D'],
    ["curly quote inside straight span", '"He said \u201Chi\u201D"'],
  ];
  for (const [name, prose] of cases) {
    const result = scanQuoteSpans(prose);
    assert.equal(result.ok, false, name);
    assert.equal(result.code, "unsupported_quotes", name);
  }
});

test("speaker scanner nested-straight heuristic keeps ordinary dialogue and documents the residual case", () => {
  // Normal closing quotes are followed by whitespace, punctuation, or end.
  const dialogue = scanQuoteSpans('"Hi," he said, "bye."');
  assert.equal(dialogue.ok, true);
  assert.equal(dialogue.spans.length, 2);
  const trailing = scanQuoteSpans('"Hello "');
  assert.equal(trailing.ok, true);
  assert.equal(trailing.spans.length, 1);
  // A quote after whitespace followed by a letter is treated as a nested
  // opening and fails closed.
  assert.equal(scanQuoteSpans('"outer "inner" end"').ok, false);
  // Residual documented ambiguity: with a space after the inner opening quote
  // the delimiters are undecidable and parse as two adjacent pairs.
  const residual = scanQuoteSpans('"outer " inner" end"');
  assert.equal(residual.ok, true);
  assert.equal(residual.spans.length, 2);
});

test("speaker marker insertion places each marker immediately before its opening quote", () => {
  const prose = '"Hi," he said, "bye."';
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const marked = markProseWithQuoteMarkers(prose, scan.spans);
  assert.equal(marked, '\u27E6q1\u27E7"Hi," he said, \u27E6q2\u27E7"bye."');
  // Stored prose is untouched; only the prompt copy carries markers.
  assert.equal(prose, '"Hi," he said, "bye."');
  // Markers carry the source-order q numbers across mixed styles.
  const mixed = scanQuoteSpans('"A." \u201CB.\u201D');
  assert.equal(mixed.ok, true);
  assert.equal(
    markProseWithQuoteMarkers('"A." \u201CB.\u201D', mixed.spans),
    '\u27E6q1\u27E7"A." \u27E6q2\u27E7\u201CB.\u201D',
  );
});

test("speaker candidate builder orders present, named-near, named-in-prose with id tie-break", () => {
  // The filler keeps the hooded figure's name match outside the named-near
  // radius of every quote span.
  const filler = "The dock creaks and the river rises. ".repeat(12);
  const prose = `The ferryman says "All aboard." ${filler}Odile waves. A hooded figure waits.`;
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const snapshot = {
    npcs: [
      { id: "npc:3", name: "Hooded figure", knownToPlayer: false, status: "active" },
      { id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" },
      { id: "npc:2", name: "Odile", knownToPlayer: true, status: "active" },
      { id: "npc:4", name: "Closed guide", knownToPlayer: true, status: "closed" },
      { id: "npc:5", name: "Noted guide", knownToPlayer: true, status: "busy at the desk" },
    ],
    scene: { presentIds: ["player", "npc:2", "npc:5"] },
  };
  const candidates = buildSpeakerCandidates(snapshot, prose, scan.spans);
  // Present first (player is not an NPC candidate), then named-near (Ferryman
  // is named inside the quote span radius), then named-in-prose (the hooded
  // figure is named far from any quote). The closed NPC is never a candidate.
  assert.deepEqual(
    candidates.map((candidate) => [candidate.id, candidate.source]),
    [
      ["npc:2", "present"],
      ["npc:5", "present"],
      ["npc:1", "named-near"],
      ["npc:3", "named-in-prose"],
    ],
  );
});

test("speaker candidate builder breaks ties by ascending npc id and bounds names to 80 code points", () => {
  const prose = 'Alpha and Beta argue. "Quiet," says Alpha.';
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const longName = "N".repeat(100);
  const snapshot = {
    npcs: [
      { id: "npc:10", name: "Beta", knownToPlayer: true, status: "active" },
      { id: "npc:2", name: "Alpha", knownToPlayer: true, status: "active" },
      { id: "npc:3", name: longName, knownToPlayer: true, status: "active" },
    ],
    scene: { presentIds: [] },
  };
  const candidates = buildSpeakerCandidates(snapshot, prose, scan.spans);
  // Both named near the quote; ascending numeric id order, not string order.
  assert.deepEqual(
    candidates.map((candidate) => candidate.id),
    ["npc:2", "npc:10"],
  );
  const withLong = buildSpeakerCandidates(
    { npcs: [snapshot.npcs[2]], scene: { presentIds: ["npc:3"] } },
    prose,
    scan.spans,
  );
  assert.equal(withLong.length, 1);
  assert.equal([...withLong[0].name].length, SPEAKER_LABEL_LIMITS.candidateNameCodePointsMax);
});

test("speaker candidate name matching is whole-word and case-insensitive on the full name", () => {
  assert.deepEqual(findNameMatchStarts("Ferryman", "The ferryman waits."), [4]);
  assert.deepEqual(findNameMatchStarts("Ferryman", "The ferrymen wait."), []);
  assert.deepEqual(findNameMatchStarts("Odile", "odile, the clerk"), [0]);
  // A shared first name does not match a different full name.
  assert.deepEqual(findNameMatchStarts("Odile Bright", "Odile waits."), []);
  assert.deepEqual(findNameMatchStarts("Odile Bright", "Odile Bright waits."), [0]);
  // Names next to punctuation still match.
  assert.deepEqual(findNameMatchStarts("Ferryman", "(Ferryman)"), [1]);
});

test("speaker candidate lines carry only id, bounded name, and source tag", () => {
  const prose = 'The ferryman says "All aboard."';
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const sentinelWant = "SENTINEL-WANT-9f2a";
  const sentinelKnows = "SENTINEL-KNOWS-7b1c";
  const sentinelSummary = "SENTINEL-SUMMARY-3d4e";
  const snapshot = {
    npcs: [
      {
        id: "npc:1",
        name: "Ferryman",
        knownToPlayer: true,
        status: "active",
        want: sentinelWant,
        knows: [sentinelKnows],
        summary: sentinelSummary,
        nextAction: "SENTINEL-NEXT-5a6b",
      },
    ],
    scene: { presentIds: ["npc:1"], location: "River dock", time: { day: 1, part: "morning" } },
  };
  const candidates = buildSpeakerCandidates(snapshot, prose, scan.spans);
  const messages = buildSpeakerMessages({ prose, spans: scan.spans, candidates });
  const user = messages[1].content;
  assert.ok(user.includes("npc:1 = Ferryman"));
  assert.equal(user.includes(sentinelWant), false);
  assert.equal(user.includes(sentinelKnows), false);
  assert.equal(user.includes(sentinelSummary), false);
  assert.equal(user.includes("SENTINEL-NEXT-5a6b"), false);
  // The minimal structural input accepts a public-snapshot-shaped object.
  assert.equal(messages[0].content, SPEAKER_SYSTEM_TEXT);
  assert.equal(messages.length, 2);
});

test("speaker system text is capped, ends with the child-safety rule once, and keeps a unique opening", () => {
  assert.ok(SPEAKER_SYSTEM_TEXT.length <= SPEAKER_LABEL_LIMITS.systemCapUtf16);
  assert.equal(SPEAKER_SYSTEM_TEXT.endsWith(CHILD_SAFETY_RULE), true);
  assert.equal(
    SPEAKER_SYSTEM_TEXT.indexOf(CHILD_SAFETY_RULE),
    SPEAKER_SYSTEM_TEXT.length - CHILD_SAFETY_RULE.length,
  );
  assert.equal(SPEAKER_SYSTEM_TEXT.startsWith(SPEAKER_SYSTEM_OPENING), true);
  for (const needle of EXISTING_OPENINGS) {
    assert.equal(SPEAKER_SYSTEM_TEXT.includes(needle), false, needle);
    assert.equal(SPEAKER_SYSTEM_OPENING.startsWith(needle), false, needle);
  }
});

test("speaker messages hold all candidates, the whole marked prose, and the answer contract", () => {
  const prose = '"One." Then \u201CTwo.\u201D';
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const candidates = [
    { id: "npc:1", name: "Ferryman", source: "present" },
    { id: "npc:2", name: "Odile", source: "named-near" },
    { id: "npc:3", name: "Stranger", source: "named-in-prose" },
  ];
  const messages = buildSpeakerMessages({ prose, spans: scan.spans, candidates });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  const user = messages[1].content;
  assert.ok(user.includes("  you = the player character"));
  assert.ok(user.includes("  npc:1 = Ferryman\n"));
  assert.ok(user.includes("  npc:2 = Odile (named near)"));
  assert.ok(user.includes("  npc:3 = Stranger (named in prose)"));
  assert.ok(user.includes("  ? = unknown or not listed"));
  assert.ok(user.includes("  narration = quoted text that is not speech"));
  assert.ok(user.includes('\u27E6q1\u27E7"One." Then \u27E6q2\u27E7\u201CTwo.\u201D'));
  assert.ok(user.includes("Answer one line per marked quote: qN: speaker, mood"));
});

test("speaker fit cuts only candidate source tags and never candidates, prose, or markers", () => {
  const prose = '"One." Then \u201CTwo.\u201D';
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  const candidates = [
    { id: "npc:1", name: "Ferryman", source: "present" },
    { id: "npc:2", name: "Odile", source: "named-near" },
    { id: "npc:3", name: "Stranger", source: "named-in-prose" },
  ];
  const input = { prose, spans: scan.spans, candidates };
  const withTags = buildSpeakerMessages(input, { includeSourceTags: true });
  const withoutTags = buildSpeakerMessages(input, { includeSourceTags: false });
  const tokensWith = estimatePromptTokens(withTags);
  const tokensWithout = estimatePromptTokens(withoutTags);
  assert.ok(tokensWith > tokensWithout);

  // A budget between the two measurements applies the tag-only cut and fits.
  const maxContext = tokensWithout + 1 + SPEAKER_LABEL_LIMITS.outputTokenCap + 600;
  const model = { maxContext, maxOutputTokens: null };
  const fit = fitSpeakerMessages(model, input);
  assert.equal(fit.ok, true);
  assert.deepEqual(fit.cuts, ["speaker:drop_candidate_tags"]);
  const user = fit.messages[1].content;
  assert.equal(user.includes("(named near)"), false);
  assert.equal(user.includes("(named in prose)"), false);
  // Every candidate id and name, the complete prose, and every marker stay.
  for (const candidate of candidates) {
    assert.ok(user.includes(candidate.id), candidate.id);
    assert.ok(user.includes(candidate.name), candidate.name);
  }
  assert.ok(user.includes('\u27E6q1\u27E7"One." Then \u27E6q2\u27E7\u201CTwo.\u201D'));

  // A generous budget fits with tags and no cut.
  const roomy = fitSpeakerMessages({ maxContext: 128000, maxOutputTokens: null }, input);
  assert.equal(roomy.ok, true);
  assert.deepEqual(roomy.cuts, []);
  assert.ok(roomy.messages[1].content.includes("(named near)"));
});

test("speaker fit returns prompt_capacity before any provider call when the core cannot fit", () => {
  // The qualification fixture: a 12,000-code-point Turn with 20 quoted spans
  // and 70 candidate NPCs.
  const unit = "a".repeat(580) + ' "Quoted line." ';
  let prose = unit.repeat(20);
  prose += "a".repeat(PROBE_LIMITS.proseMax - prose.length);
  assert.equal([...prose].length, 12000);
  const scan = scanQuoteSpans(prose);
  assert.equal(scan.ok, true);
  assert.equal(scan.spans.length, 20);
  const candidates = Array.from({ length: 70 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: `Person number ${index + 1}`,
    source: index % 2 === 0 ? "named-near" : "named-in-prose",
  }));
  const input = { prose, spans: scan.spans, candidates };

  // A large context fits the whole fixture with every candidate and marker.
  const roomy = fitSpeakerMessages({ maxContext: 128000, maxOutputTokens: null }, input);
  assert.equal(roomy.ok, true);
  const roomyUser = roomy.messages[1].content;
  for (const candidate of candidates) {
    assert.ok(roomyUser.includes(candidate.id), candidate.id);
  }
  for (const span of scan.spans) {
    assert.ok(roomyUser.includes(`\u27E6q${span.q}\u27E7`), `q${span.q}`);
  }

  // A small context fails closed with prompt_capacity after the tag-only cut.
  const tight = fitSpeakerMessages({ maxContext: 4096, maxOutputTokens: null }, input);
  assert.equal(tight.ok, false);
  assert.equal(tight.code, "prompt_capacity");
  assert.deepEqual(tight.cuts, ["speaker:drop_candidate_tags"]);
});

test("speaker strict parser accepts the line contract and normalizes tokens", () => {
  const candidates = ["npc:1", "npc:2"];
  const valid = parseSpeakerResponse("q1: npc:1, angry\nq2: you, neutral", candidates, 2);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.rows, [
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  // ? and unknown both normalize to the canonical stored unknown.
  const question = parseSpeakerResponse("q1: ?, neutral", candidates, 1);
  assert.deepEqual(question.rows, [{ q: 1, speaker: "unknown" }]);
  const unknown = parseSpeakerResponse("q1: unknown, neutral", candidates, 1);
  assert.deepEqual(unknown.rows, [{ q: 1, speaker: "unknown" }]);
  // Case-insensitive special tokens and q prefix; mood content is ignored.
  const cased = parseSpeakerResponse("Q1: YOU, an unusual mood word", candidates, 1);
  assert.deepEqual(cased.rows, [{ q: 1, speaker: "you" }]);
  const narration = parseSpeakerResponse("q1: Narration, neutral", candidates, 1);
  assert.deepEqual(narration.rows, [{ q: 1, speaker: "narration" }]);
  // Blank lines are ignored.
  const blanks = parseSpeakerResponse("\nq1: npc:2, sad\n\n", candidates, 1);
  assert.deepEqual(blanks.rows, [{ q: 1, speaker: "npc:2" }]);
  // Mood may contain commas; only the speaker token is validated.
  const commaMood = parseSpeakerResponse("q1: npc:1, angry, very angry", candidates, 1);
  assert.deepEqual(commaMood.rows, [{ q: 1, speaker: "npc:1" }]);
});

test("speaker strict parser fails all-or-nothing on every invalid shape", () => {
  const candidates = ["npc:1"];
  const cases = [
    ["missing row", "q1: npc:1, angry", 2],
    ["duplicate row", "q1: npc:1, angry\nq1: you, sad", 1],
    ["extra row", "q1: npc:1, angry\nq2: you, sad", 1],
    ["out-of-range row", "q2: npc:1, angry", 1],
    ["zero row", "q0: npc:1, angry", 1],
    ["invented npc id", "q1: npc:9, angry", 1],
    ["unlisted but real-looking id", "q1: npc:2, angry", 1],
    ["case-changed npc id", "q1: NPC:1, angry", 1],
    ["fuzzy name instead of id", "q1: Ferryman, angry", 1],
    ["coerced bad name", "q1: somebody, angry", 1],
    ["malformed line", "q1 npc:1 angry", 1],
    ["missing mood", "q1: npc:1,", 1],
    ["blank mood", "q1: npc:1,   ", 1],
    ["missing speaker", "q1: , angry", 1],
    ["markdown fence", "```\nq1: npc:1, angry\n```", 1],
    ["prose chatter", "Here are the labels:\nq1: npc:1, angry", 1],
    ["empty reply", "", 1],
    ["whitespace reply", "   \n  ", 1],
  ];
  for (const [name, text, quoteCount] of cases) {
    const result = parseSpeakerResponse(text, candidates, quoteCount);
    assert.equal(result.ok, false, name);
    assert.equal(result.code, "invalid_response", name);
  }
});

test("speaker row coverage check is exact", () => {
  assert.equal(speakerRowsCoverSpans([{ q: 1 }, { q: 2 }], 2), true);
  assert.equal(speakerRowsCoverSpans([{ q: 1 }], 2), false);
  assert.equal(speakerRowsCoverSpans([{ q: 1 }, { q: 3 }], 2), false);
  assert.equal(speakerRowsCoverSpans([{ q: 2 }, { q: 1 }], 2), false);
  assert.equal(speakerRowsCoverSpans([], 0), true);
  assert.equal(speakerRowsCoverSpans([{ q: 1 }], 0), false);
});
