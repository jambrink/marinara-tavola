import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  DRAFTS_MAX_JSON_CHARS,
  EMPTY_FIND_RESULT,
  MAX_DRAFTS_PER_CAMPAIGN,
  MAX_DRAFTS_PER_LINE,
  MAX_FIND_RESULTS_PER_GROUP,
  MAX_FIND_TOKENS,
  MAX_READ_EXTRA_IDS,
  MAX_READ_LINE_MARKS,
  MAX_REVEALED_INSTANT_TURNS,
  READ_STATE_MAX_JSON_CHARS,
  VISIT_AWAY_MS,
  advanceReadMark,
  buildFindPool,
  buildWelcomeBackModel,
  computeReadTurnIds,
  createFindTextCache,
  decideActEntry,
  decideActStartError,
  decideTerminalFailure,
  draftCommitClearPlan,
  draftMapGet,
  draftMapPut,
  draftMapRemove,
  emptyComposerDraft,
  findEmptySearchCopy,
  findSearchHint,
  findTokensFor,
  highlightSegments,
  instantRollNeedsStaging,
  lastReadIndexOnChain,
  lineKeyForLineId,
  parseStoredDraftMap,
  parseStoredReadState,
  parseVisitState,
  readTurnFlagsForChain,
  searchFindPool,
  serializeStoredReadState,
  shouldShowWelcomeBack,
  storySoFarRecapRows,
  welcomeBackThreadLine,
  INSTANT_REVEAL_STORAGE_KEY,
} from "../src/client/pure.ts";
import { PROBE_LIMITS } from "../src/core/limits.ts";
import {
  clearComposerDraftForSlot,
  getSessionToken,
  readComposerDraftForSlot,
  readInstantReveals,
  readLineReadMark,
  readVisitStateForCampaign,
  resetLocalStateMirror,
  saveComposerDraftForSlot,
  writeInstantReveals,
  writeLineReadMark,
  writeVisitStateForCampaign,
} from "../src/client/storage.ts";

const CID = "tavola:campaign:11111111-1111-4111-8111-111111111111";
const LINE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function turnId(n) {
  const hex = (n >>> 0).toString(16).padStart(12, "0");
  return `tavola:turn:00000000-0000-4000-8000-${hex}`;
}

function lineId(n) {
  const hex = (n >>> 0).toString(16).padStart(12, "0");
  return `cccccccc-cccc-4ccc-8ccc-${hex}`;
}

function makeTurn(n, overrides = {}) {
  const chapter = overrides.chapter ?? 1;
  const chapterEnd = overrides.chapterEnd ?? null;
  const scene = {
    location: overrides.location ?? "Lantern Quay",
    presentIds: overrides.presentIds ?? ["npc:1"],
    time: { day: 1, part: "morning" },
  };
  return {
    id: overrides.id ?? turnId(n),
    storyPoint: overrides.storyPoint ?? n,
    kind: "act",
    recap: overrides.recap ?? `Recap ${n}`,
    scene,
    story: { number: 1, chapter, chapters: 2, ended: false },
    chapterCard:
      chapterEnd !== null
        ? {
            story: 1,
            chapter,
            storyChapter: chapter,
            storyEnd: false,
            title: `Story 1 · Chapter ${chapter}`,
            recaps: [overrides.recap ?? `Recap ${n}`],
            choice: null,
          }
        : null,
    hereNow: {
      people: overrides.people ?? [
        { id: "npc:1", known: true, name: "Nerissa Vale", label: "Nerissa Vale", role: "Harbor Warden" },
      ],
      quests: overrides.quests ?? [
        {
          id: "quest:1",
          title: "Reach the lantern",
          kind: "main",
          status: "active",
          objective: "Restore the tower light.",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      learned: overrides.learned ?? [],
      carrying: overrides.carrying ?? [],
    },
  };
}

function installFakeLocalStorage(initial = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const mem = new Map(Object.entries(initial));
  const calls = { set: 0, remove: 0 };
  const fake = {
    getItem: (key) => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => {
      calls.set += 1;
      mem.set(String(key), String(value));
    },
    removeItem: (key) => {
      calls.remove += 1;
      mem.delete(key);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  resetLocalStateMirror();
  return {
    mem,
    calls,
    restore() {
      resetLocalStateMirror();
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete globalThis.localStorage;
    },
  };
}

test("read marks: page-bottom latest marks the latest Turn read and stays read when scrolling back", () => {
  const turns = [makeTurn(1), makeTurn(2), makeTurn(3)];
  // Latest Turn bottom is below mid-screen (300px line in a 600px scroller), but
  // the reader is at the reachable page bottom (20px from the end, under 90px).
  const atBottomIds = computeReadTurnIds({
    turnIds: turns.map((t) => t.id),
    bottoms: [-120, 230, 560],
    scrollerHeight: 600,
    distFromBottom: 20,
  });
  assert.deepEqual(
    atBottomIds,
    turns.map((t) => t.id),
    "page bottom marks every turn on the page",
  );
  let mark = advanceReadMark(null, turns, atBottomIds, 1000);
  assert.ok(mark);
  assert.equal(mark.turnId, turns[2].id);
  assert.deepEqual(readTurnFlagsForChain(turns, mark), [true, true, true]);

  // Scrolling back up puts the latest Turn far below the reading line.
  const scrolledBackIds = computeReadTurnIds({
    turnIds: turns.map((t) => t.id),
    bottoms: [-900, -350, 580],
    scrollerHeight: 600,
    distFromBottom: 900,
  });
  assert.deepEqual(
    scrolledBackIds,
    [turns[0].id, turns[1].id],
    "only turns already above the reading line are reported, never the latest turn",
  );
  const afterBack = advanceReadMark(mark, turns, scrolledBackIds, 2000);
  assert.equal(afterBack, mark, "no state change and same reference when nothing new is read");
  assert.deepEqual(readTurnFlagsForChain(turns, afterBack), [true, true, true]);
});

test("read marks: reading-line frontier is monotonic, branch-safe, and regeneration-safe", () => {
  const t1 = makeTurn(1);
  const t2 = makeTurn(2);
  const t3 = makeTurn(3);
  const t4 = makeTurn(4);

  const firstIds = computeReadTurnIds({
    turnIds: [t1.id, t2.id, t3.id],
    bottoms: [120, 290, 420],
    scrollerHeight: 600,
    distFromBottom: 700,
  });
  assert.deepEqual(firstIds, [t1.id, t2.id]);
  let mark = advanceReadMark(null, [t1, t2, t3, t4], firstIds, 100);
  assert.deepEqual(readTurnFlagsForChain([t1, t2, t3, t4], mark), [true, true, false, false]);

  // Scrolling up cannot unread-mark t2.
  mark = advanceReadMark(mark, [t1, t2, t3, t4], [], 200);
  assert.deepEqual(readTurnFlagsForChain([t1, t2, t3, t4], mark), [true, true, false, false]);

  // t3 passes mid-screen later.
  mark = advanceReadMark(mark, [t1, t2, t3, t4], [t3.id], 300);
  assert.deepEqual(readTurnFlagsForChain([t1, t2, t3, t4], mark), [true, true, true, false]);

  // Regenerating t3 creates sibling t3b at the same story point: t3b is not auto-read.
  const t3b = makeTurn(3, { id: turnId(103), recap: "Regenerated sibling" });
  const regenChain = [t1, t2, t3b, t4];
  assert.deepEqual(readTurnFlagsForChain(regenChain, mark), [true, true, false, false]);

  // Reading t3b at page bottom advances the frontier to t3b without losing t1/t2.
  mark = advanceReadMark(mark, regenChain, [t3b.id], 400);
  assert.equal(mark.turnId, t3b.id);
  assert.deepEqual(readTurnFlagsForChain(regenChain, mark), [true, true, true, false]);
});

test("read state storage: per durable line separation, corrupt storage safety, and size bounds", () => {
  const fake = installFakeLocalStorage();
  try {
    const mA = { turnId: turnId(5), storyPoint: 5, ids: [], updatedAt: 100 };
    const mB = { turnId: turnId(9), storyPoint: 9, ids: [], updatedAt: 200 };
    writeLineReadMark(CID, LINE_A, mA);
    writeLineReadMark(CID, LINE_B, mB);
    assert.equal(lineKeyForLineId(LINE_A), LINE_A);
    assert.equal(lineKeyForLineId("not-a-line"), "unlisted");

    // Simulate browser restart: clear in-memory mirror only; localStorage persists.
    resetLocalStateMirror();
    assert.equal(readLineReadMark(CID, LINE_A)?.turnId, turnId(5));
    assert.equal(readLineReadMark(CID, LINE_B)?.turnId, turnId(9));
    assert.equal(readLineReadMark(CID, LINE_A)?.storyPoint, 5);

    // Corrupt JSON in localStorage never throws and yields empty defaults.
    const key = "tavola:read:v1:" + CID;
    fake.mem.set(key, "{broken");
    resetLocalStateMirror();
    assert.equal(readLineReadMark(CID, LINE_A), null);
    assert.deepEqual(parseStoredReadState("{"), { v: 1, lines: {} });
    assert.deepEqual(parseStoredReadState("null"), { v: 1, lines: {} });
    assert.deepEqual(parseStoredReadState('{"v":2,"lines":{}}'), { v: 1, lines: {} });
    assert.deepEqual(parseStoredReadState("x".repeat(READ_STATE_MAX_JSON_CHARS + 1)), { v: 1, lines: {} });

    // Field-level validation and bounded line count and extra id ring.
    const lines = {};
    for (let i = 0; i < MAX_READ_LINE_MARKS + 20; i += 1) {
      const key = lineId(i + 1);
      lines[key] = {
        turnId: turnId(i + 1),
        storyPoint: i + 1,
        updatedAt: i + 1,
        ids: [...Array.from({ length: 4 }, (_, k) => turnId(10_000 + k)), "bad-id", turnId(1), turnId(1)],
      };
    }
    lines["__proto__"] = { turnId: turnId(1), storyPoint: 1, updatedAt: 999999, ids: [] };
    lines["bad key"] = { turnId: turnId(1), storyPoint: 1, updatedAt: 999999, ids: [] };
    lines[lineId(999)] = { turnId: "bad", storyPoint: -1, updatedAt: NaN, ids: [] };
    const parsed = parseStoredReadState(JSON.stringify({ v: 1, lines }));
    assert.equal(Object.keys(parsed.lines).length, MAX_READ_LINE_MARKS);
    assert.equal(parsed.lines[lineId(1)], undefined, "oldest updatedAt line mark evicted");
    const sample = parsed.lines[lineId(40)];
    assert.ok(sample, "recent line kept");
    assert.ok(sample.ids.length <= MAX_READ_EXTRA_IDS, "extra ids bounded");
    assert.ok(!sample.ids.includes("bad-id"));
    assert.ok(serializeStoredReadState(parsed).length < READ_STATE_MAX_JSON_CHARS);

    // Extra ids on one line are capped to the last MAX_READ_EXTRA_IDS.
    const oneLines = {};
    oneLines[LINE_A] = {
      turnId: turnId(5),
      storyPoint: 5,
      updatedAt: 10,
      ids: Array.from({ length: 60 }, (_, k) => turnId(30_000 + k)),
    };
    const oneParsed = parseStoredReadState(JSON.stringify({ v: 1, lines: oneLines }));
    assert.equal(oneParsed.lines[LINE_A]?.ids.length, MAX_READ_EXTRA_IDS);
    assert.equal(oneParsed.lines[LINE_A]?.ids.at(-1), turnId(30_059));
  } finally {
    fake.restore();
  }
});

test("read state storage: memory fallback under throwing localStorage never loses or resurrects state", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem() {
          throw new Error("blocked");
        },
        setItem() {
          throw new Error("quota/blocked");
        },
        removeItem() {
          throw new Error("blocked");
        },
      },
    });
    resetLocalStateMirror();
    const mark = { turnId: turnId(3), storyPoint: 3, ids: [], updatedAt: 50 };
    assert.doesNotThrow(() => writeLineReadMark(CID, LINE_A, mark));
    assert.equal(readLineReadMark(CID, LINE_A)?.turnId, turnId(3));

    saveComposerDraftForSlot(CID, LINE_A, turnId(3), { kind: "do", text: "Draft under quota" }, 100);
    assert.equal(
      readComposerDraftForSlot(CID, LINE_A, turnId(3))?.text,
      "Draft under quota",
      "draft survives in session mirror when localStorage writes throw",
    );
    clearComposerDraftForSlot(CID, LINE_A, turnId(3));
    assert.equal(
      readComposerDraftForSlot(CID, LINE_A, turnId(3)),
      null,
      "cleared draft never resurrects from stale backing storage",
    );
  } finally {
    resetLocalStateMirror();
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});

test("CP3 instant reveal integrates with storage seam without weakening reload or concealment", () => {
  const fake = installFakeLocalStorage();
  try {
    const base = { turnKind: "act", hasRoll: true, hasCheck: true, isLiveHead: true };
    // Before Roll reveal nothing is persisted: a reload still stages the check.
    assert.deepEqual(readInstantReveals(), []);
    assert.equal(fake.mem.get(INSTANT_REVEAL_STORAGE_KEY) ?? null, null);
    assert.equal(
      instantRollNeedsStaging({ ...base, revealed: readInstantReveals().includes(turnId(4)) }),
      true,
    );

    writeInstantReveals([turnId(4)]);
    resetLocalStateMirror(); // simulated reload
    assert.deepEqual(readInstantReveals(), [turnId(4)]);
    assert.equal(
      instantRollNeedsStaging({ ...base, revealed: readInstantReveals().includes(turnId(4)) }),
      false,
      "after reveal and reload the Turn renders unstaged",
    );

    // Corrupt reveal storage falls back to empty list, which keeps concealment staged.
    fake.mem.set(INSTANT_REVEAL_STORAGE_KEY, "{not-json");
    resetLocalStateMirror();
    assert.deepEqual(readInstantReveals(), []);
    assert.equal(
      instantRollNeedsStaging({ ...base, revealed: readInstantReveals().includes(turnId(4)) }),
      true,
      "corrupt reveal storage never disables concealment",
    );

    // Bounded to MAX_REVEALED_INSTANT_TURNS, deduplicated.
    writeInstantReveals(Array.from({ length: 400 }, (_, i) => turnId(20_000 + (i % 300))));
    assert.ok(readInstantReveals().length <= MAX_REVEALED_INSTANT_TURNS);
  } finally {
    fake.restore();
  }
});

test("long-campaign read marks stay O(1) in stored size across thousands of turns", () => {
  const turns = Array.from({ length: 2000 }, (_, i) => makeTurn(i + 1));
  let mark = null;
  for (let start = 0; start < turns.length; start += 25) {
    const batch = turns.slice(start, start + 25).map((t) => t.id);
    mark = advanceReadMark(mark, turns, batch, 1000 + start);
  }
  assert.ok(mark);
  assert.equal(lastReadIndexOnChain(turns, mark), 1999);
  assert.ok(readTurnFlagsForChain(turns, mark).every(Boolean), "every turn up to frontier stays read");
  const serialized = serializeStoredReadState({ v: 1, lines: { [LINE_A]: mark } });
  assert.ok(serialized.length < 2000, `stored read mark stays small: ${serialized.length} chars`);

  // 1,000 Find items run in bounded linear time and cap results per group.
  const manyTurns = Array.from({ length: 1200 }, (_, i) =>
    makeTurn(i + 1, { recap: `Shared lantern word number ${i + 1}` }),
  );
  const fullMark = mark;
  const pool = buildFindPool({
    chainTurns: manyTurns,
    pageTurns: manyTurns.slice(-25),
    readMark: fullMark,
    isLiveView: true,
  });
  const result = searchFindPool(pool, "lantern");
  assert.equal(result.totalMatches, 1200);
  const recapGroup = result.groups.find((g) => g.key === "recaps");
  assert.equal(recapGroup?.items.length, MAX_FIND_RESULTS_PER_GROUP);
  assert.equal(recapGroup?.total, 1200);
  assert.equal(result.truncated, true);
});

test("Find: cross-chapter read recaps, reached-only pools, and no unreached names/facts/recaps", () => {
  const ch1t1 = makeTurn(1, {
    chapter: 1,
    recap: "Wenna traded a brass seal at the ferry.",
    location: "Old Ferry Steps",
    people: [{ id: "npc:7", known: true, name: "Wenna", label: "Wenna", role: "Ferry trader" }],
    learned: [
      { id: "fact:1", kind: "clue", text: "Wenna keeps a brass seal.", due: null, dueShownStoryPoint: null },
    ],
    carrying: ["Brass seal"],
  });
  const ch1t2 = makeTurn(2, {
    chapter: 1,
    chapterEnd: 1,
    recap: "The ferry left before dawn.",
    location: "Old Ferry Steps",
  });
  const ch2t1 = makeTurn(3, {
    chapter: 2,
    recap: "Sister Halden opened the lock house.",
    location: "Lock House",
    people: [
      { id: "npc:5", known: true, name: "Sister Halden", label: "Sister Halden", role: "Tower Keeper" },
    ],
    carrying: [],
  });
  // Latest Turn written while away: names, facts, carrying, and recap must not leak.
  const ch2t2 = makeTurn(4, {
    chapter: 2,
    location: "Hidden Saltglass Belfry",
    recap: "SECRET_RECAP_Vesper_Morn_took_the_silver_astrolabe",
    people: [
      {
        id: "npc:9",
        known: true,
        name: "Vesper Morn",
        label: "Vesper Morn",
        role: "Astrolabe thief",
      },
    ],
    learned: [
      {
        id: "fact:99",
        kind: "clue",
        text: "SECRET_FACT_Vesper_Morn_stole_the_silver_astrolabe",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    quests: [
      {
        id: "quest:99",
        title: "SECRET_QUEST_bell_of_dusk",
        kind: "main",
        status: "active",
        objective: "SECRET_OBJ_belfry",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    carrying: ["SECRET_CARRY_silver_astrolabe"],
  });
  const chain = [ch1t1, ch1t2, ch2t1, ch2t2];
  // Only Chapter 1 and ch2t1 have been read (e.g. read before leaving).
  let mark = advanceReadMark(null, chain, [ch1t1.id, ch1t2.id, ch2t1.id], 1000);

  const pool = buildFindPool({
    chainTurns: chain,
    pageTurns: [ch2t1, ch2t2],
    readMark: mark,
    isLiveView: true,
  });
  const serializedPool = JSON.stringify(pool);
  for (const forbidden of [
    "Vesper Morn",
    "silver_astrolabe",
    "silver astrolabe",
    "Hidden Saltglass Belfry",
    "SECRET_",
    "bell_of_dusk",
    "Astrolabe thief",
  ]) {
    assert.equal(serializedPool.includes(forbidden), false, `Find pool must not contain ${forbidden}`);
  }
  assert.ok(serializedPool.includes("Wenna"), "earlier chapter read recap is in pool");

  const cross = searchFindPool(pool, "wenna seal");
  assert.ok(cross.totalMatches >= 1, "multi-token Find matches earlier chapter read recap/facts");
  assert.equal(searchFindPool(pool, "Vesper").totalMatches, 0);
  assert.equal(searchFindPool(pool, "astrolabe").totalMatches, 0);
  assert.equal(searchFindPool(pool, "belfry").totalMatches, 0);
  assert.deepEqual(searchFindPool(pool, "   "), EMPTY_FIND_RESULT);

  // Story so far shares the exact same read truth.
  const rows = storySoFarRecapRows(chain, [ch2t1, ch2t2], mark, ch2t1.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].recap, "Sister Halden opened the lock house.");
  assert.equal(rows[0].current, true);
  assert.equal(rows[1].recap, null, "unread recap string never reaches the row model");
  assert.equal(rows[1].read, false);
  assert.equal(JSON.stringify(rows).includes("SECRET_RECAP"), false);

  // Once the player reads the new Turn, shared read state unlocks all three views.
  mark = advanceReadMark(mark, chain, [ch2t2.id], 2000);
  const afterPool = buildFindPool({
    chainTurns: chain,
    pageTurns: [ch2t1, ch2t2],
    readMark: mark,
    isLiveView: true,
  });
  assert.ok(searchFindPool(afterPool, "Vesper").totalMatches > 0, "now read Turn is searchable");
});

test("Find on earlier pages limits facts, people, and recaps to reached turns on that page", () => {
  const reached = makeTurn(5, {
    chapter: 2,
    recap: "Reached ledger note about copper.",
    location: "Copper Archive",
    learned: [
      { id: "fact:5", kind: "clue", text: "Reached copper clue", due: null, dueShownStoryPoint: null },
    ],
    carrying: ["Copper token"],
  });
  const unreadBelow = makeTurn(6, {
    chapter: 2,
    recap: "UNREAD_PAGE_RECAP_zinc",
    location: "Zinc Vault",
    learned: [
      { id: "fact:6", kind: "clue", text: "UNREACHED_FACT_zinc_alloy", due: null, dueShownStoryPoint: null },
    ],
    carrying: ["UNREACHED_CARRY_zinc_ingot"],
    people: [{ id: "npc:22", known: true, label: "Zinc Stranger", role: "Collector" }],
  });
  // Chain extends past this earlier page (chapters 3 exists and was read).
  const later = makeTurn(7, {
    chapter: 3,
    recap: "Later chapter read turn.",
  });
  const chain = [reached, unreadBelow, later];
  const mark = { turnId: reached.id, storyPoint: reached.storyPoint, ids: [later.id], updatedAt: 10 };
  // Later chapter is explicitly read, while unreadBelow is NOT read.
  const pool = buildFindPool({
    chainTurns: chain,
    pageTurns: [reached, unreadBelow],
    readMark: mark,
    isLiveView: false,
  });
  const text = JSON.stringify(pool);
  assert.equal(text.includes("UNREAD_PAGE_RECAP_zinc"), false);
  assert.equal(text.includes("UNREACHED_FACT_zinc_alloy"), false);
  assert.equal(text.includes("UNREACHED_CARRY_zinc_ingot"), false);
  assert.equal(text.includes("Zinc Stranger"), false);
  assert.ok(text.includes("Reached ledger note about copper."));
  assert.ok(text.includes("Reached copper clue"));
  assert.ok(text.includes("Copper token"));
  // Earlier page pool never pulls recaps from later chapters into page-limited results.
  assert.equal(
    pool.recaps.some((item) => item.text.includes("Later chapter")),
    false,
  );
  assert.ok(findSearchHint(false).includes("Later pages stay hidden."));
  assert.ok(findEmptySearchCopy(false).includes("This page's recaps you have read"));
});

test("Find highlight segments preserve original text and handle overlapping tokens without regex HTML", () => {
  const tokens = findTokensFor("Wenna seal " + Array.from({ length: 20 }, (_, i) => `t${i}`).join(" "));
  assert.equal(tokens.length, MAX_FIND_TOKENS);
  const text = "Wenna's brass seal sealWenna <script>alert(1)</script> wen";
  const segments = highlightSegments(text, ["Wenna", "seal", "Wenna seal"]);
  assert.equal(segments.map((s) => s.text).join(""), text, "segments concatenate to original text");
  assert.ok(segments.some((s) => s.match && s.text.toLowerCase() === "wenna"));
  assert.ok(!segments.some((s) => s.text.includes("<mark")), "highlighter emits plain strings, not HTML");

  const cache = createFindTextCache(32);
  assert.equal(cache.lower("AbC"), "abc");
  for (let i = 0; i < 100; i += 1) cache.lower(`Item-${i}`);
  assert.equal(cache.lower("ZzZ"), "zzz", "bounded cache continues to work after eviction");
});

test("Welcome back model stops With you, thread, and Last turns at last read projection under New turn", () => {
  const t1 = makeTurn(1, {
    location: "Quay",
    recap: "Opening at the quay.",
    quests: [],
    learned: [],
    carrying: [],
  });
  const t2 = makeTurn(2, {
    location: "Tower Stair",
    recap: "Read turn at the stair.",
    people: [{ id: "npc:1", known: true, label: "Nerissa Vale", role: "Harbor Warden" }],
    quests: [
      {
        id: "quest:1",
        title: "Climb stair",
        status: "active",
        objective: "Reach the door",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  const t3 = makeTurn(3, {
    location: "SECRET_LOCATION_Belfry",
    recap: "SECRET_UNREAD_RECAP_Vesper_arrives",
    people: [{ id: "npc:9", known: true, label: "Vesper Morn" }],
    quests: [
      {
        id: "quest:99",
        title: "SECRET_QUEST",
        status: "active",
        objective: "SECRET_OBJ",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    learned: [{ id: "fact:99", kind: "clue", text: "SECRET_FACT_TEXT", due: null, dueShownStoryPoint: null }],
  });
  const chain = [t1, t2, t3];
  const readMark = { turnId: t2.id, storyPoint: 2, ids: [], updatedAt: 100 };

  const model = buildWelcomeBackModel({
    chainTurns: chain,
    readMark,
    activeLineName: "Main line",
    composer: { kind: "do", text: "Check the chain" },
    composerCanWrite: true,
  });
  assert.ok(model);
  assert.equal(model.unread, true);
  assert.match(model.newTurnLabel, /^New turn/u);
  assert.equal(model.primaryReadLabel, "Read the new turn");
  assert.equal(model.location, "Tower Stair", "title comes from last read Turn, not unread latest");
  assert.equal(model.anchorTurnId, t2.id);
  assert.deepEqual(model.people, [{ id: "npc:1", label: "Nerissa Vale" }]);
  assert.equal(model.thread?.label, "Quest · Active");
  assert.equal(model.thread?.text, "Climb stair. Reach the door");
  assert.equal(model.showDraft, true);
  assert.equal(model.draftText, "Check the chain");
  assert.deepEqual(
    model.recaps.map((r) => r.recap),
    ["Opening at the quay.", "Read turn at the stair."],
  );
  const modelJson = JSON.stringify(model);
  for (const bad of [
    "SECRET_LOCATION_Belfry",
    "SECRET_UNREAD_RECAP",
    "Vesper Morn",
    "SECRET_QUEST",
    "SECRET_FACT",
  ]) {
    assert.equal(modelJson.includes(bad), false, `model must not leak ${bad}`);
  }

  // No read turn at all yields no card and never reveals head records.
  assert.equal(
    buildWelcomeBackModel({
      chainTurns: chain,
      readMark: null,
      activeLineName: "Main line",
      composer: emptyComposerDraft(),
      composerCanWrite: true,
    }),
    null,
  );

  // Thread priority: active quest > due > promise/debt > offered quest (labelled Offered).
  const baseT = makeTurn(9, {
    quests: [
      {
        id: "q1",
        title: "Offered ask",
        status: "offered",
        objective: "Offered objective",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    learned: [{ id: "f1", kind: "promise", text: "A kept promise", due: null, dueShownStoryPoint: null }],
  });
  assert.deepEqual(welcomeBackThreadLine(baseT), { label: "Promised", text: "A kept promise" });
  const offeredOnly = { ...baseT, hereNow: { ...baseT.hereNow, learned: [] } };
  assert.deepEqual(welcomeBackThreadLine(offeredOnly), {
    label: "Quest · Offered",
    text: "Offered ask",
  });
});

test("Welcome back eligibility: fresh return only, dismissal persists, no job/check/staged nagging", () => {
  const baseInput = {
    freshMount: true,
    isLiveView: true,
    campaignTabPlay: true,
    jobActive: false,
    pendingCheckPresent: false,
    instantStaged: false,
    headTurnId: turnId(3),
    latestTurnId: turnId(3),
    lastReadTurnId: turnId(2),
    dismissedHeadTurnId: null,
    nowMs: 1_000_000,
    lastVisitAt: 1_000_000 - 60_000, // 1 minute ago
    browserRestart: false,
    hasDraftAtHead: false,
  };
  assert.equal(shouldShowWelcomeBack(baseInput), true, "unread latest on fresh return shows card");
  assert.equal(shouldShowWelcomeBack({ ...baseInput, freshMount: false }), false, "not on mount-repeat");
  assert.equal(
    shouldShowWelcomeBack({ ...baseInput, isLiveView: false }),
    false,
    "not on earlier page switch",
  );
  assert.equal(
    shouldShowWelcomeBack({ ...baseInput, dismissedHeadTurnId: turnId(3) }),
    false,
    "dismissed head never nags",
  );
  for (const patch of [
    { jobActive: true },
    { pendingCheckPresent: true },
    { instantStaged: true },
    { lastReadTurnId: null },
    { headTurnId: null },
  ]) {
    assert.equal(shouldShowWelcomeBack({ ...baseInput, ...patch }), false, JSON.stringify(patch));
  }

  const allRead = { ...baseInput, lastReadTurnId: turnId(3) };
  assert.equal(shouldShowWelcomeBack(allRead), false, "short absence with everything read stays quiet");
  assert.equal(
    shouldShowWelcomeBack({ ...allRead, lastVisitAt: 1_000_000 - VISIT_AWAY_MS - 1 }),
    true,
    "60 minute absence shows catch-up",
  );
  assert.equal(
    shouldShowWelcomeBack({ ...allRead, browserRestart: true, hasDraftAtHead: true }),
    true,
    "browser restart with draft shows card",
  );
  assert.equal(shouldShowWelcomeBack({ ...allRead, browserRestart: true, hasDraftAtHead: false }), false);

  // Visit persistence through localStorage and dismissal surviving a reload.
  const fake = installFakeLocalStorage();
  try {
    writeVisitStateForCampaign(CID, {
      lastVisitAt: 5_000,
      dismissedHeadTurnId: turnId(3),
      sessionToken: "tok-1",
    });
    resetLocalStateMirror();
    const loaded = readVisitStateForCampaign(CID);
    assert.equal(loaded.dismissedHeadTurnId, turnId(3));
    assert.equal(loaded.lastVisitAt, 5_000);
    assert.equal(loaded.sessionToken, "tok-1");

    fake.mem.set("tavola:visit:v1:" + CID, '{"lastVisitAt":"bad","dismissedHeadTurnId":"nope"}');
    resetLocalStateMirror();
    assert.deepEqual(readVisitStateForCampaign(CID), parseVisitState(null));

    // Session token is stable within a session and bounded.
    const originalSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    try {
      const sm = new Map();
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: {
          getItem: (k) => (sm.has(k) ? sm.get(k) : null),
          setItem: (k, v) => sm.set(k, String(v)),
          removeItem: (k) => sm.delete(k),
        },
      });
      const tA = getSessionToken();
      assert.equal(getSessionToken(), tA, "session token stable in one session");
      sm.clear(); // browser restart clears session storage
      assert.notEqual(getSessionToken(), tA, "new browser session gets a new session token");
    } finally {
      if (originalSession) Object.defineProperty(globalThis, "sessionStorage", originalSession);
      else delete globalThis.sessionStorage;
    }
  } finally {
    fake.restore();
  }
});

test("drafts: keyed by campaign and line/head Turn, never cross lines, bounded, survive restart", () => {
  let map = parseStoredDraftMap(null);
  map = draftMapPut(map, {
    activeLineId: LINE_A,
    headTurnId: turnId(5),
    draft: { kind: "say", text: "Draft on line A" },
    updatedAt: 100,
  });
  map = draftMapPut(map, {
    activeLineId: LINE_B,
    headTurnId: turnId(5), // shared tip head, different durable line!
    draft: { kind: "do", text: "Draft on line B" },
    updatedAt: 110,
  });
  assert.equal(draftMapGet(map, LINE_A, turnId(5))?.text, "Draft on line A");
  assert.equal(draftMapGet(map, LINE_B, turnId(5))?.text, "Draft on line B");
  assert.equal(draftMapGet(map, null, turnId(5)), null);

  // Removing/clearing one slot never touches the other line.
  map = draftMapRemove(map, LINE_A, turnId(5));
  assert.equal(draftMapGet(map, LINE_A, turnId(5)), null);
  assert.equal(draftMapGet(map, LINE_B, turnId(5))?.text, "Draft on line B");

  // Text bound in code points (2000 cp).
  const astral = "🌊".repeat(2100);
  map = draftMapPut(map, {
    activeLineId: LINE_A,
    headTurnId: turnId(6),
    draft: { kind: "say", text: astral },
    updatedAt: 120,
  });
  const storedText = draftMapGet(map, LINE_A, turnId(6))?.text ?? "";
  assert.equal(Array.from(storedText).length, PROBE_LIMITS.actionTextMax);
  assert.ok(storedText.endsWith("🌊"), "astral characters never split mid-surrogate");

  // Per-line cap of 8 and campaign cap of 64.
  for (let i = 0; i < 12; i += 1) {
    map = draftMapPut(map, {
      activeLineId: LINE_A,
      headTurnId: turnId(100 + i),
      draft: { kind: "do", text: `Draft ${i}` },
      updatedAt: 1_000 + i,
    });
  }
  const lineAEntries = map.entries.filter((entry) => entry.lineKey === LINE_A);
  assert.ok(lineAEntries.length <= MAX_DRAFTS_PER_LINE);
  assert.equal(draftMapGet(map, LINE_A, turnId(100)), null, "oldest per-line draft evicted");

  let wide = parseStoredDraftMap(null);
  for (let line = 0; line < 20; line += 1) {
    for (let h = 0; h < 5; h += 1) {
      wide = draftMapPut(wide, {
        activeLineId: lineId(line + 1),
        headTurnId: turnId(500 + line * 10 + h),
        draft: { kind: "say", text: `w-${line}-${h}` },
        updatedAt: 10_000 + line * 10 + h,
      });
    }
  }
  assert.ok(wide.entries.length <= MAX_DRAFTS_PER_CAMPAIGN);
  assert.ok(JSON.stringify(wide).length < DRAFTS_MAX_JSON_CHARS);

  // Blank text clears entry; malformed shapes and oversize strings parse safely.
  map = draftMapPut(map, {
    activeLineId: LINE_B,
    headTurnId: turnId(5),
    draft: { kind: "do", text: "   " },
    updatedAt: 999,
  });
  assert.equal(draftMapGet(map, LINE_B, turnId(5)), null);
  assert.deepEqual(parseStoredDraftMap("{oops"), { v: 1, entries: [] });
  assert.deepEqual(parseStoredDraftMap("x".repeat(DRAFTS_MAX_JSON_CHARS + 1)), { v: 1, entries: [] });
  const messy = parseStoredDraftMap(
    JSON.stringify({
      v: 1,
      entries: [
        null,
        42,
        { lineKey: LINE_A, headTurnId: "bad", kind: "say", text: "x", updatedAt: 1 },
        { lineKey: LINE_A, headTurnId: turnId(7), kind: "shout", text: "y", updatedAt: 1 },
      ],
    }),
  );
  assert.equal(messy.entries.length, 0);

  // Browser restart persistence via storage seam.
  const fake = installFakeLocalStorage();
  try {
    saveComposerDraftForSlot(
      CID,
      LINE_A,
      turnId(9),
      { kind: "do", text: "Keep across browser restart" },
      500,
    );
    resetLocalStateMirror();
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, turnId(9)), {
      kind: "do",
      text: "Keep across browser restart",
    });
    assert.equal(readComposerDraftForSlot(CID, LINE_B, turnId(9)), null);

    fake.mem.set("tavola:drafts:v1:" + CID, "not json at all");
    resetLocalStateMirror();
    assert.equal(readComposerDraftForSlot(CID, LINE_A, turnId(9)), null);
  } finally {
    fake.restore();
  }
});

test("Retry versus Check again and clear-only-on-commit draft semantics", () => {
  // Only ordinary Say/Do commit on the matching slot clears the composer text.
  assert.deepEqual(draftCommitClearPlan({ kind: "say", text: "Hello" }, true), {
    removeSubmittedDraft: true,
    clearComposerText: true,
  });
  assert.deepEqual(draftCommitClearPlan({ kind: "do", text: "Go" }, false), {
    removeSubmittedDraft: true,
    clearComposerText: false,
  });
  assert.deepEqual(draftCommitClearPlan({ kind: "roll", checkId: "c1" }, true), {
    removeSubmittedDraft: false,
    clearComposerText: false,
  });
  assert.deepEqual(draftCommitClearPlan({ kind: "back_off" }, true), {
    removeSubmittedDraft: false,
    clearComposerText: false,
  });

  // Real start/terminal decisions: unverified asks to confirm (Check again), never a fresh id.
  assert.deepEqual(decideTerminalFailure("publication_unverified"), { action: "confirm" });
  const networkStart = decideActStartError({
    status: 0,
    kind: "network",
    message: "Network down",
    code: null,
    issues: [],
    currentRevision: null,
    jobId: null,
  });
  assert.equal(networkStart.action, "error");
  assert.equal(
    networkStart.freshRequestId,
    false,
    "network start error keeps stored request for Check again",
  );

  const interruptedStart = decideActStartError({
    status: 409,
    kind: "interrupted",
    message: "Interrupted",
    code: "interrupted",
    issues: [],
    currentRevision: null,
    jobId: null,
  });
  assert.equal(interruptedStart.action, "interrupted");
  assert.equal(interruptedStart.freshRequestId, true, "interrupted Retry uses a fresh request id");

  const requestId = "33333333-4444-4555-8666-777777777777";
  const entryReplay = decideActEntry({
    state: "active",
    inflightJobId: null,
    stored: {
      requestId,
      jobId: null,
      expectedHeadRequestId: "44444444-5555-4666-8777-777777777777",
      action: { kind: "do", text: "Inspect the bell" },
    },
  });
  assert.equal(entryReplay.action, "replay");
  assert.equal(entryReplay.requestId, requestId, "replay keeps stored request id");

  // Structural pin on play.tsx: draft deletion runs only in the committed branch,
  // pagehide flush is wired, and Check again replays the stored request journal.
  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  assert.ok(playSource.includes('window.addEventListener("pagehide", flushComposerDraftNow)'));
  assert.ok(playSource.includes("const clearPlan = draftCommitClearPlan("));
  const applyStart = playSource.indexOf("const applyActDecision = useCallback(");
  assert.ok(applyStart >= 0);
  const applyEnd = playSource.indexOf("const applyRegenerateDecision", applyStart);
  const applyBlock = playSource.slice(applyStart, applyEnd);
  const committedAt = applyBlock.indexOf('if (decision.action === "committed")');
  const terminalAt = applyBlock.indexOf('if (decision.action === "terminal")', committedAt);
  assert.ok(committedAt >= 0 && terminalAt > committedAt);
  const committedBlock = applyBlock.slice(committedAt, terminalAt);
  const outsideCommitted = applyBlock.slice(0, committedAt) + applyBlock.slice(terminalAt);
  assert.ok(committedBlock.includes("clearComposerDraftForSlot("));
  assert.equal(
    outsideCommitted.includes("clearComposerDraftForSlot("),
    false,
    "no failure, cancel, Retry, or Check again branch clears a draft",
  );
  assert.ok(
    playSource.includes("const checkAgainAct = () => {\n    const stored = readAct(campaignId);") &&
      playSource.includes("void replayStoredAct(stored);"),
    "Check again replays the stored request id",
  );
  assert.ok(playSource.includes("const requestId = generateRequestId();"));
});

test("Play surfaces: Story so far owns Find and recaps, no Play History button, CP3 seam preserved", () => {
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  const soFarSource = readFileSync(new URL("../src/client/views/story-so-far.tsx", import.meta.url), "utf8");
  const backSource = readFileSync(new URL("../src/client/views/welcome-back.tsx", import.meta.url), "utf8");
  const stylesSource = readFileSync(new URL("../src/client/play-styles.ts", import.meta.url), "utf8");

  assert.ok(readerSource.includes('kind: "story-so-far"'));
  assert.ok(!readerSource.includes('kind: "history"'), "no History recap drawer kind in Play shell");
  assert.ok(readerSource.includes('data-testid="story-so-far-button"'));
  assert.ok(soFarSource.includes('data-testid="story-so-far-panel"'));
  assert.ok(soFarSource.includes("Read this turn to see its recap."));
  assert.ok(soFarSource.includes('role="search"'));
  assert.ok(backSource.includes('data-testid="welcome-back-new-turn"'));
  assert.ok(backSource.includes("Last turns"));
  assert.ok(backSource.includes("With you"));

  // Instants still use pure staging predicate and local reveal IDs, now through storage seam.
  assert.ok(readerSource.includes("instantRollNeedsStaging({"));
  assert.ok(readerSource.includes("writeInstantReveals(next)"));
  assert.ok(readerSource.includes("readInstantReveals()"));
  assert.equal(readerSource.includes("useLayoutEffect"), false, "only host-shim React hooks used");

  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(stylesSource), false, "no px font sizes in play styles");
});
