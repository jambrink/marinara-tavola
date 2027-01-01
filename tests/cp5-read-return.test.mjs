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
  correctionDraftCarryReconcile,
  createFindTextCache,
  decideActEntry,
  decideActStartError,
  decideArrivalRun,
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
  initialBranchLineReadMark,
  initialPhoneBarState,
  initialScrollIntentState,
  instantRollNeedsStaging,
  lastReadIndexOnChain,
  lastReadTurnExcluding,
  lineKeyForLineId,
  mergeReadLineMarks,
  findPartialScopeText,
  noteLayoutScrollGuard,
  noteProgrammaticScroll,
  noteRealScrollInput,
  noteTouchScrollSession,
  parseStoredDraftMap,
  serializeStoredDraftMap,
  parseStoredReadState,
  parseVisitState,
  phoneBarInertState,
  phoneBarRampPx,
  phoneBarReduce,
  phoneBarScrollProgress,
  phoneBarTargetP,
  readTurnFlagsForChain,
  reduceScrollIntent,
  searchFindPool,
  selectLookTurn,
  selectSceneContextTurn,
  sendRevealCheck,
  cancelSendFollowForNavigation,
  captureOrdinarySendFollow,
  initialSendFollowState,
  isOrdinaryActAction,
  noteSendFollowScroll,
  reconcileUnreadArrivedMarker,
  serializeStoredReadState,
  shouldFollowSend,
  shouldFrameArrival,
  shouldRecordArrivalMarker,
  shouldShowWelcomeBack,
  signModel,
  signTimerHome,
  stepTurnJump,
  storySoFarRecapRows,
  unreadArrivalSignEligible,
  waitingBlockAboveDockFade,
  welcomeBackThreadLine,
  INSTANT_REVEAL_STORAGE_KEY,
  PHONE_BAR_OPEN_INERT_BELOW,
  PHONE_BAR_END_RELEASE_EXTRA_PX,
  PHONE_BAR_RAMP_MIN_PX,
  PHONE_BAR_RELEASE_SCROLL_PX,
  PHONE_BAR_STRIP_INERT_ABOVE,
  REAL_SCROLL_INPUT_WINDOW_MS,
  SEND_REVEAL_MAX_RESCROLLS,
  SEND_REVEAL_MAX_TOTAL_RESCROLLS,
} from "../src/client/pure.ts";
import { autoHeadTurnForContext } from "../src/client/art/auto-plan.ts";
import { escapeEventTargetsHost, handleModalEscapeKey } from "../src/client/ui/modal.ts";
import {
  baseTurnsWithLiveCurrentProjection,
  liveCurrentReaderProjection,
  projectReaderTurns,
  placeRunsForTurns,
  readerDueLine,
} from "../src/client/reader/model.ts";
import { parseStoredActState, serializeActState } from "../src/client/pure.ts";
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
    createdAt: overrides.createdAt ?? new Date(Date.UTC(2026, 0, 1, 0, n, 0)).toISOString(),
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
  const t3b = makeTurn(3, {
    id: turnId(103),
    recap: "Regenerated sibling",
    createdAt: "2026-01-02T00:00:00.000Z",
  });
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
  const fullMark = advanceReadMark(
    null,
    manyTurns,
    manyTurns.map((t) => t.id),
    2_000,
  );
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
  // Only ordinary Say/Do commit on the submission slot clears stored draft; visible
  // composer clears only when slot and kind/text still match submission.
  assert.deepEqual(
    draftCommitClearPlan(
      { kind: "say", text: "Hello" },
      {
        submittedSlot: { activeLineId: LINE_A, headTurnId: turnId(1) },
        storedAtSubmittedSlot: { kind: "say", text: "Hello" },
        currentLineId: LINE_A,
        currentHeadTurnId: turnId(1),
        currentDraft: { kind: "say", text: "Hello" },
      },
    ),
    { removeSubmittedDraft: true, clearComposerText: true },
  );
  assert.deepEqual(
    draftCommitClearPlan(
      { kind: "do", text: "Go" },
      {
        submittedSlot: { activeLineId: LINE_A, headTurnId: turnId(1) },
        storedAtSubmittedSlot: { kind: "do", text: "Go" },
        currentLineId: LINE_B,
        currentHeadTurnId: turnId(1),
        currentDraft: { kind: "do", text: "Other line draft" },
      },
    ),
    { removeSubmittedDraft: true, clearComposerText: false },
  );
  assert.deepEqual(
    draftCommitClearPlan(
      { kind: "roll", checkId: "c1" },
      {
        submittedSlot: { activeLineId: LINE_A, headTurnId: turnId(1) },
        storedAtSubmittedSlot: { kind: "do", text: "Go" },
        currentLineId: LINE_A,
        currentHeadTurnId: turnId(1),
        currentDraft: { kind: "do", text: "Go" },
      },
    ),
    { removeSubmittedDraft: false, clearComposerText: false },
  );
  assert.deepEqual(
    draftCommitClearPlan(
      { kind: "back_off" },
      {
        submittedSlot: null,
        storedAtSubmittedSlot: null,
        currentLineId: LINE_A,
        currentHeadTurnId: turnId(1),
        currentDraft: { kind: "say", text: "Hi" },
      },
    ),
    { removeSubmittedDraft: false, clearComposerText: false },
  );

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
  // No History drawer kind in the DrawerEntry union; History is a full-height
  // subview reached from the Menu, not a drawer. The DrawerEntry type is the
  // source of truth for drawer kinds.
  const drawerEntryMatch = readerSource.match(/type DrawerEntry =[\s\S]*?(?=;\n)/u);
  assert.ok(drawerEntryMatch, "DrawerEntry type found");
  assert.ok(!drawerEntryMatch[0].includes('"history"'), "no History drawer kind in DrawerEntry union");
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

test("unread-return scene context: masthead, dock, and Here & Now use last read Turn or redact, never unread latest", () => {
  const t1 = makeTurn(1, { location: "Archive Desk" });
  const t2 = makeTurn(2, { location: "Archive Reading Desk" });
  const t3 = makeTurn(3, {
    location: "Thornwick Glasshouse",
    people: [{ id: "npc:9", known: true, name: "Corwin Larkspur", label: "Corwin Larkspur" }],
    recap: "Corwin Larkspur lifts the Coral Lantern.",
  });
  const chain = [t1, t2, t3];
  const readMark = { turnId: t2.id, storyPoint: t2.storyPoint, ids: [], updatedAt: 10 };
  const lastRead = lastReadTurnExcluding(chain, readMark, t3.id);
  assert.equal(lastRead?.id, t2.id);

  const hiddenLatest = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: true,
    preferredTurn: t3,
    lastReadTurn: lastRead,
  });
  assert.equal(hiddenLatest?.id, t2.id, "scene bar uses last read Turn, not unread latest");

  // Even if a caller passes an unread ambient Turn as preferred, hidden latest wins.
  const hiddenBeatsAmbient = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: true,
    preferredTurn: t3,
    lastReadTurn: t1,
  });
  assert.equal(hiddenBeatsAmbient?.id, t1.id);

  // No read Turn yet: safe redaction (null), never the unread latest Turn.
  const redacted = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: true,
    preferredTurn: t3,
    lastReadTurn: lastReadTurnExcluding(chain, null, t3.id),
  });
  assert.equal(redacted, null);

  // Once latest is read, preferred live context (latest) is used again.
  const readLatest = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: false,
    preferredTurn: t3,
    lastReadTurn: t2,
  });
  assert.equal(readLatest?.id, t3.id);

  // Staged instant keeps pre-staged Turn and earlier pages keep page-local Turn.
  assert.equal(
    selectSceneContextTurn({
      isLiveView: true,
      instantStaged: true,
      instantPreStagedTurn: t2,
      latestLiveTurnHidden: true,
      preferredTurn: t3,
      lastReadTurn: t2,
    })?.id,
    t2.id,
  );
  assert.equal(
    selectSceneContextTurn({
      isLiveView: false,
      instantStaged: false,
      instantPreStagedTurn: null,
      latestLiveTurnHidden: true,
      preferredTurn: t1,
      lastReadTurn: t2,
    })?.id,
    t1.id,
  );

  // Unread recaps stay locked in Story so far under that same mark.
  const rows = storySoFarRecapRows(chain, [t1, t2, t3], readMark, null);
  assert.equal(rows[1]?.recap, t2.recap);
  assert.equal(rows[2]?.read, false);
  assert.equal(rows[2]?.recap, null);
});

test("look turn follows the reading line: staged, unread latest, correction, and earlier pages", () => {
  const t1 = makeTurn(1, { location: "Archive Desk" });
  const t2 = makeTurn(2, { location: "Archive Reading Desk" });
  const t3 = makeTurn(3, { location: "Thornwick Glasshouse" });
  const lastRead = t2;

  // Staged instant keeps the pre-staged Turn, never the concealed staged Turn.
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: true,
      instantPreStagedTurn: t2,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: true,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: t2,
    }),
    t2,
  );
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: true,
      instantPreStagedTurn: null,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: false,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: null,
    }),
    null,
  );

  // The reading-line Turn is the unread latest: fall back to the safe scene
  // Turn (the last read Turn), never the unread Turn.
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: true,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: lastRead,
    }),
    lastRead,
  );
  // Safe redaction when no Turn is read yet.
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: true,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: null,
    }),
    null,
  );

  // Otherwise the reading-line Turn wins, including an older Turn while
  // rereading and the read latest Turn at the end.
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t1,
      readingLineIsUnreadLatest: false,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: t3,
    }),
    t1,
  );
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: false,
      latestTurnId: t3.id,
      latestProjectedTurn: null,
      sceneBarTurn: t3,
    }),
    t3,
  );

  // A correction head's projection applies only when the reading line rests on
  // the latest story Turn; an older reading-line Turn keeps its own scene.
  const projected = { ...t3, scene: { ...t3.scene, location: "Corrected Glasshouse" } };
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t3,
      readingLineIsUnreadLatest: false,
      latestTurnId: t3.id,
      latestProjectedTurn: projected,
      sceneBarTurn: t3,
    }),
    projected,
  );
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t2,
      readingLineIsUnreadLatest: false,
      latestTurnId: t3.id,
      latestProjectedTurn: projected,
      sceneBarTurn: t3,
    }),
    t2,
  );

  // Earlier pages use their page-local reading-line Turn; the unread-latest
  // and correction rules are live-page only.
  assert.equal(
    selectLookTurn({
      isLiveView: false,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: t1,
      readingLineIsUnreadLatest: true,
      latestTurnId: t3.id,
      latestProjectedTurn: projected,
      sceneBarTurn: t2,
    }),
    t1,
  );

  // No reading-line Turn means no look Turn (neutral palette).
  assert.equal(
    selectLookTurn({
      isLiveView: true,
      instantStaged: false,
      instantPreStagedTurn: null,
      readingLineTurn: null,
      readingLineIsUnreadLatest: false,
      latestTurnId: null,
      latestProjectedTurn: null,
      sceneBarTurn: null,
    }),
    null,
  );
});

test("send following: real end or visible story end follows, rereading above the end never moves", () => {
  // At the real end (within READ_AT_BOTTOM_PX = 90), the send follows.
  assert.equal(
    shouldFollowSend({ distFromBottom: 0, storyEndBottomPx: null, scrollerClientHeight: 700 }),
    true,
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 90, storyEndBottomPx: null, scrollerClientHeight: 700 }),
    true,
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 50, storyEndBottomPx: 900, scrollerClientHeight: 700 }),
    true,
    "real end wins even when the measured story end sits below the viewport",
  );

  // Past the threshold, a visible story end still follows so the waiting block
  // appears in view.
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: 640, scrollerClientHeight: 700 }),
    true,
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: 700, scrollerClientHeight: 700 }),
    true,
    "story end exactly at the viewport bottom is still on screen",
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: 0, scrollerClientHeight: 700 }),
    true,
  );

  // Rereading above the end: the story end is below the viewport, so nothing
  // moves and unread text above is preserved.
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: 701, scrollerClientHeight: 700 }),
    false,
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 1200, storyEndBottomPx: 2400, scrollerClientHeight: 700 }),
    false,
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: -40, scrollerClientHeight: 700 }),
    false,
    "a story end scrolled past the top is not visible",
  );
  assert.equal(
    shouldFollowSend({ distFromBottom: 200, storyEndBottomPx: null, scrollerClientHeight: 700 }),
    false,
    "no measurable story end past the threshold never follows",
  );

  // A custom threshold overrides READ_AT_BOTTOM_PX.
  assert.equal(
    shouldFollowSend({
      distFromBottom: 120,
      storyEndBottomPx: null,
      scrollerClientHeight: 700,
      bottomThresholdPx: 150,
    }),
    true,
  );
});

test("send reveal verification: waiting block fully above the dock top fade", () => {
  // The dock's top fade is 30px (DOCK_TOP_FADE_PX) above dock.top; the block
  // must sit fully above it, with the same 1px tolerance the platform proof
  // asserts.
  const dockTop = 800;
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: dockTop - 30, dockTopViewportPx: dockTop }),
    true,
    "block bottom exactly at the fade top is above the fade",
  );
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: dockTop - 29, dockTopViewportPx: dockTop }),
    true,
    "1px tolerance keeps a rounding-level overlap passing",
  );
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: dockTop - 28, dockTopViewportPx: dockTop }),
    false,
    "2px into the fade fails",
  );
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: dockTop + 40, dockTopViewportPx: dockTop }),
    false,
    "a block stranded behind the fade fails",
  );
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: dockTop - 200, dockTopViewportPx: dockTop }),
    true,
    "a block well above the fade passes",
  );
  // The fade moves with the dock: the same block bottom passes against a
  // settled dock and fails against a dock that grew 80px (hint card mount).
  assert.equal(waitingBlockAboveDockFade({ blockBottomViewportPx: 754, dockTopViewportPx: 800 }), true);
  assert.equal(
    waitingBlockAboveDockFade({ blockBottomViewportPx: 754, dockTopViewportPx: 720 }),
    false,
    "the same block bottom is behind the fade once the dock grew",
  );
});

test("send reveal session: late layout changes re-verify, player input and follow loss stop it, budgets bound it", () => {
  // The waiting block's geometry is not final when the reveal first scrolls:
  // the job details replace the short starting placeholder on the first
  // status poll and the dock can grow when a hint card mounts. The session
  // must stay alive after a good measurement so those late changes are
  // re-verified instead of stranding the block behind the fade.
  const base = {
    following: true,
    realInputSinceReveal: false,
    attempts: 0,
    totalAttempts: 0,
    maxAttempts: SEND_REVEAL_MAX_RESCROLLS,
    maxTotalAttempts: SEND_REVEAL_MAX_TOTAL_RESCROLLS,
  };
  // A violated measurement with budget remaining re-scrolls and counts it.
  const first = sendRevealCheck({ ...base, aboveFade: false });
  assert.equal(first.action, "rescroll");
  assert.equal(first.attempts, 1);
  assert.equal(first.totalAttempts, 1);
  // A settled measurement parks the watcher and opens a fresh episode budget.
  const settled = sendRevealCheck({ ...base, aboveFade: true, attempts: 2, totalAttempts: 2 });
  assert.equal(settled.action, "settled");
  assert.equal(settled.attempts, 0);
  assert.equal(settled.totalAttempts, 2, "the whole-session count keeps accumulating");
  // So a late change after settling (block growth, dock growth) re-scrolls.
  const late = sendRevealCheck({
    ...base,
    aboveFade: false,
    attempts: settled.attempts,
    totalAttempts: settled.totalAttempts,
  });
  assert.equal(late.action, "rescroll");
  assert.equal(late.attempts, 1);
  assert.equal(late.totalAttempts, 3);
  // Follow loss stops the session even while the geometry is violated.
  assert.equal(sendRevealCheck({ ...base, aboveFade: false, following: false }).action, "stop");
  // Deliberate player input since the reveal stops the session, whether the
  // geometry currently passes or not: a player who took over is never pulled
  // back by a late layout change.
  assert.equal(sendRevealCheck({ ...base, aboveFade: false, realInputSinceReveal: true }).action, "stop");
  assert.equal(sendRevealCheck({ ...base, aboveFade: true, realInputSinceReveal: true }).action, "stop");
  // The per-episode budget bounds consecutive re-scrolls without a settled
  // measurement in between.
  const episodeExhausted = sendRevealCheck({
    ...base,
    aboveFade: false,
    attempts: SEND_REVEAL_MAX_RESCROLLS,
    totalAttempts: SEND_REVEAL_MAX_RESCROLLS,
  });
  assert.equal(episodeExhausted.action, "stop");
  // The whole-session cap bounds the total across episodes.
  const totalExhausted = sendRevealCheck({
    ...base,
    aboveFade: false,
    attempts: 0,
    totalAttempts: SEND_REVEAL_MAX_TOTAL_RESCROLLS,
  });
  assert.equal(totalExhausted.action, "stop");
  // Settled geometry with the follow held and no input keeps the session
  // alive (parked), so the next late change still gets verified.
  assert.equal(sendRevealCheck({ ...base, aboveFade: true }).action, "settled");
});

test("send following cancellation: intentional upward scroll cancels, jitter and downward scrolls do not", () => {
  // One deliberate event against a followed send captured at scrollTop 1000.
  const followed = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 700,
    scrollTop: 1000,
  });
  assert.equal(followed.following, true);

  const once = (state, scrollTop, deliberate = true, cancelPx) =>
    noteSendFollowScroll({ state, scrollTop, deliberate, cancelPx });

  // A single upward delta beyond the 8 px threshold cancels, exactly like the
  // old per-event rule.
  assert.equal(once(followed, 980).cancelled, true);
  assert.equal(once(followed, 991).cancelled, true);
  assert.equal(once(followed, 993).cancelled, false, "sub-margin jitter does not cancel");
  assert.equal(once(followed, 1000).cancelled, false);
  assert.equal(
    once(followed, 1200).cancelled,
    false,
    "downward scrolls (including our own reveal) never cancel",
  );
  assert.equal(once(followed, 995, true, 4).cancelled, true, "a custom margin overrides the default");

  // Cancellation clears the follow and the pending reveal but keeps the
  // ordinary-send marker, so the arrival still cannot use proximity framing.
  const cancelled = once(followed, 980);
  assert.equal(cancelled.state.following, false);
  assert.equal(cancelled.state.revealPending, false);
  assert.equal(cancelled.state.ordinaryPending, true);
});

test("send following cancellation accumulates consecutive deliberate upward deltas", () => {
  // A slow reread of many small upward movements cancels the follow just like
  // one large flick: 7 px + 7 px exceeds the 8 px threshold together.
  let state = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 700,
    scrollTop: 1000,
  });
  const step = (scrollTop, deliberate = true) => {
    const result = noteSendFollowScroll({ state, scrollTop, deliberate });
    state = result.state;
    return result.cancelled;
  };
  assert.equal(step(993), false, "first 7 px upward event stays under the threshold");
  assert.equal(step(986), true, "second 7 px upward event accumulates past the threshold and cancels");
  assert.equal(state.following, false);
  assert.equal(state.ordinaryPending, true, "the ordinary marker survives scroll cancellation");

  // A deliberate downward movement resets the run, so the next upward events
  // start accumulating from zero again.
  state = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 700,
    scrollTop: 1000,
  });
  assert.equal(step(993), false);
  assert.equal(step(1010), false, "deliberate downward movement resets the run");
  assert.equal(step(1003), false, "a fresh 7 px upward event after the reset stays under");
  assert.equal(step(996), true, "the next 7 px accumulates past the threshold");

  // Programmatic and layout movement never accumulates and never cancels, but
  // position tracking stays correct: deltas are measured from the actual
  // current position after the programmatic move.
  state = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 700,
    scrollTop: 1000,
  });
  assert.equal(step(993), false, "7 px deliberate upward starts a run");
  assert.equal(step(1500, false), false, "a programmatic jump down neither cancels nor resets the run");
  assert.equal(step(1493, false), false, "programmatic movement keeps not counting");
  assert.equal(
    step(1486),
    true,
    "deliberate upward after programmatic movement measures from the actual position and accumulates the earlier run",
  );

  // A long run of sub-threshold programmatic events never cancels on its own.
  state = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 700,
    scrollTop: 1000,
  });
  for (let top = 999; top >= 900; top -= 1) {
    assert.equal(step(top, false), false, `programmatic event at ${top} never cancels`);
  }
  assert.equal(state.following, true);
});

test("arrival framing: ordinary send frames only while followed, other arrivals keep the near-bottom rule", () => {
  // An unfollowed ordinary Say/Do send never falls back to the proximity rule,
  // even when the reader sits well inside the old 560 px window: a rereading
  // player is not moved by their own send.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: false,
      distFromBottom: 0,
    }),
    false,
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: false,
      distFromBottom: 300,
    }),
    false,
    "inside the old near-bottom window an unfollowed ordinary send still does not frame",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: false,
      distFromBottom: 559,
    }),
    false,
  );

  // A followed ordinary send frames its arrival regardless of distance.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: true,
      distFromBottom: 0,
    }),
    true,
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: true,
      distFromBottom: 5000,
    }),
    true,
    "following, not proximity, drives an ordinary send arrival",
  );

  // Other arrivals (regeneration, Roll, Back off, head moves) keep the
  // pre-change near-bottom rule with its exact boundary.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 0,
    }),
    true,
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 559,
    }),
    true,
    "a non-send arrival near the end keeps near-bottom framing",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 560,
    }),
    false,
    "the near-bottom boundary is exclusive, as before",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 5000,
    }),
    false,
    "a non-send arrival far from the end does not frame",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 700,
      nearBottomPx: 800,
    }),
    true,
    "a custom threshold overrides the default",
  );
});

test("arrival framing: any story-covering overlay prevents framing, and exposure never depends on overlays", () => {
  // A followed own send at the story end frames when no overlay is open.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: true,
      stillFollowing: true,
      distFromBottom: 0,
    }),
    true,
  );
  // With any story-covering overlay open (the component supplies the combined
  // drawer, lightbox, paint dialog, auto review, and Welcome back state), the
  // same arrival never frames: the reading position stays on the older Turn,
  // so the active Turn id never reaches the arrived Turn and the automatic
  // painting exposure rule (active Turn id equal to the latest Turn id) stays
  // false. No paid reserve or generation starts while the story is concealed.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: true,
      ordinarySendArrival: true,
      stillFollowing: true,
      distFromBottom: 0,
    }),
    false,
    "a followed own-send arrival never frames under a story-covering overlay",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: true,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 0,
    }),
    false,
    "a near-bottom non-own arrival never frames under a story-covering overlay either",
  );
  // The gate never retracts genuine exposure: the head projection reads the
  // exposed flag and takes no overlay input, so opening a lightbox after
  // exposure leaves the exposed head and its run unchanged.
  const head = { id: "turn:arrived" };
  const exposedBase = {
    isLiveView: true,
    liveActionReady: true,
    exposed: true,
    isHeadInstantStaged: false,
    headTurn: head,
  };
  assert.equal(autoHeadTurnForContext(exposedBase), head);
  assert.equal(autoHeadTurnForContext({ ...exposedBase, exposed: false }), null);
});

test("Find and rail jumps partially cancel a followed send but keep the ordinary arrival classification", () => {
  // A followed ordinary send at the story end.
  const sent = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: 640,
    scrollerClientHeight: 700,
    scrollTop: 1200,
  });
  assert.equal(sent.following, true);
  assert.equal(sent.revealPending, true);
  assert.equal(sent.ordinaryPending, true);

  // The player deliberately jumps to an older Find result or rail place
  // while the Narrator is still writing. The shared navigation path clears
  // the follow and the pending reveal but keeps the ordinary marker.
  const navigated = cancelSendFollowForNavigation(sent);
  assert.equal(navigated.following, false, "the jump cancels the follow");
  assert.equal(navigated.revealPending, false, "the jump clears the pending reveal");
  assert.equal(navigated.ordinaryPending, true, "the arrival stays classified as an ordinary send");

  // The commit gate then refuses to frame the arrived Turn even at distance
  // zero, so the reader stays at the chosen older target.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: navigated.ordinaryPending,
      stillFollowing: navigated.following,
      distFromBottom: 0,
    }),
    false,
    "an ordinary arrival after a deliberate jump never frames, even at the bottom",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: navigated.ordinaryPending,
      stillFollowing: navigated.following,
      distFromBottom: 300,
    }),
    false,
    "inside the near-bottom window the jumped-away ordinary arrival still does not frame",
  );

  // Without the jump the same followed send would have framed.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: sent.ordinaryPending,
      stillFollowing: sent.following,
      distFromBottom: 5000,
    }),
    true,
    "the followed send frames when no navigation cancelled it",
  );
});

test("ordinary Retry and Check again classify their arrival like a composer send; resolution retries stay non-ordinary", () => {
  // The stored-action predicate separates ordinary Say/Do actions from
  // Roll/Back off resolutions, for both Retry and Check again.
  assert.equal(isOrdinaryActAction({ kind: "say", text: "Open the ledger." }), true);
  assert.equal(isOrdinaryActAction({ kind: "do", text: "Read the signed line." }), true);
  assert.equal(isOrdinaryActAction({ kind: "roll", checkId: "check:1" }), false);
  assert.equal(isOrdinaryActAction({ kind: "back_off", checkId: "check:1" }), false);
  assert.equal(isOrdinaryActAction(null), false);

  // An ordinary retry captured while rereading (story end below the viewport)
  // is unfollowed: its arrival never frames, even inside the near-bottom
  // window, exactly like an unfollowed composer send.
  const rereadingRetry = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 300,
    storyEndBottomPx: 2000,
    scrollerClientHeight: 700,
    scrollTop: 400,
  });
  assert.equal(rereadingRetry.following, false, "a retry sent while rereading is not followed");
  assert.equal(rereadingRetry.revealPending, false, "no waiting-block reveal for an unfollowed retry");
  assert.equal(rereadingRetry.ordinaryPending, true, "the retry arrival is still marked ordinary");
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: rereadingRetry.ordinaryPending,
      stillFollowing: rereadingRetry.following,
      distFromBottom: 300,
    }),
    false,
    "an unfollowed ordinary retry never frames inside the near-bottom window",
  );

  // An ordinary retry captured at the story end is followed and frames.
  const endRetry = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: 640,
    scrollerClientHeight: 700,
    scrollTop: 1200,
  });
  assert.equal(endRetry.following, true);
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: endRetry.ordinaryPending,
      stillFollowing: endRetry.following,
      distFromBottom: 0,
    }),
    true,
    "a followed ordinary retry frames its arrival",
  );

  // A Roll/Back off resolution retry captures nothing: its arrival keeps the
  // near-bottom rule with the exact boundary.
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 300,
    }),
    true,
    "a resolution retry near the end keeps near-bottom framing",
  );
  assert.equal(
    shouldFrameArrival({
      overlayOpen: false,
      ordinarySendArrival: false,
      stillFollowing: false,
      distFromBottom: 560,
    }),
    false,
    "a resolution retry past the boundary does not frame",
  );
});

test("New-turn arrival marker clears on campaign and line changes and ignores off-chain Turn ids", () => {
  const chain = new Set(["turn:a", "turn:b", "turn:c"]);

  // A marker whose Turn is on the current chain is honoured.
  assert.equal(
    reconcileUnreadArrivedMarker({ markerTurnId: "turn:b", scopeChanged: false, chainTurnIds: chain }),
    "turn:b",
  );
  // A durable line change clears the marker.
  assert.equal(
    reconcileUnreadArrivedMarker({ markerTurnId: "turn:b", scopeChanged: true, chainTurnIds: chain }),
    null,
    "a line or campaign change clears the marker",
  );
  // A marker whose Turn is absent from the current loaded chain is ignored,
  // so eligibility and activation fall back to the actual latest Turn.
  assert.equal(
    reconcileUnreadArrivedMarker({ markerTurnId: "turn:old-line", scopeChanged: false, chainTurnIds: chain }),
    null,
    "an off-chain marker is ignored after a line switch",
  );
  assert.equal(
    reconcileUnreadArrivedMarker({ markerTurnId: null, scopeChanged: false, chainTurnIds: chain }),
    null,
  );

  // The arrival recorder records a marker only for a genuine append on the
  // same campaign and line: the previous latest Turn still on the current
  // chain, with no scope change.
  assert.equal(
    shouldRecordArrivalMarker({ previousLatestTurnId: "turn:b", chainTurnIds: chain, scopeChanged: false }),
    true,
    "an ordinary arrival appends after the previous latest Turn",
  );
  assert.equal(
    shouldRecordArrivalMarker({
      previousLatestTurnId: "turn:old-line",
      chainTurnIds: chain,
      scopeChanged: false,
    }),
    false,
    "a chain replacement within one line (diverged head move) records no marker",
  );
  assert.equal(
    shouldRecordArrivalMarker({ previousLatestTurnId: null, chainTurnIds: chain, scopeChanged: false }),
    true,
    "no previous latest Turn yet still records the arrival",
  );
  assert.equal(
    shouldRecordArrivalMarker({ previousLatestTurnId: "turn:b", chainTurnIds: chain, scopeChanged: true }),
    false,
    "a campaign or line change records no marker even when the previous latest Turn is on the new chain",
  );
});

test("New-turn arrival marker records nothing on a line switch whose new chain still contains the previous latest Turn", () => {
  // Line A chain: turn:a1 -> turn:a2 -> turn:a3, with turn:a3 the latest.
  // Line B was created at turn:a3 and extended to turn:b1, so line A's latest
  // Turn is an ancestor of line B's latest and stays on line B's loaded chain
  // (a shared chain).
  const lineBChain = new Set(["turn:a1", "turn:a2", "turn:a3", "turn:b1"]);

  // The product transition on the line-switch commit, in effect order. The
  // scope effect reconciles the held marker first: the scope change clears it.
  const heldMarker = reconcileUnreadArrivedMarker({
    markerTurnId: "turn:a3",
    scopeChanged: true,
    chainTurnIds: lineBChain,
  });
  assert.equal(heldMarker, null, "the scope change clears any held marker");

  // The arrival effect then sees the previous latest Turn (line A's turn:a3)
  // differ from the new latest (line B's turn:b1) and assigns the marker from
  // the recorder's answer. The recorder must refuse: this is a line switch,
  // not a genuine append, even though turn:a3 is still on the new chain.
  const recorded = shouldRecordArrivalMarker({
    previousLatestTurnId: "turn:a3",
    chainTurnIds: lineBChain,
    scopeChanged: true,
  });
  assert.equal(
    recorded,
    false,
    "a line switch records no arrival marker even when the previous latest Turn remains on the new chain",
  );
  const markerAfterSwitch = recorded ? "turn:b1" : null;
  assert.equal(markerAfterSwitch, null, "no New-turn marker survives the line-switch commit");

  // A genuine same-line append still records: the scope is unchanged and the
  // previous latest Turn is on the chain.
  const lineBChainAfterAppend = new Set(["turn:a1", "turn:a2", "turn:a3", "turn:b1", "turn:b2"]);
  assert.equal(
    shouldRecordArrivalMarker({
      previousLatestTurnId: "turn:b1",
      chainTurnIds: lineBChainAfterAppend,
      scopeChanged: false,
    }),
    true,
    "a genuine same-line append still records its arrival marker",
  );

  // The off-chain reconciliation still refuses a chain replacement within one
  // line (a diverged head move): the previous latest Turn left the chain.
  assert.equal(
    shouldRecordArrivalMarker({
      previousLatestTurnId: "turn:b1",
      chainTurnIds: new Set(["turn:a1", "turn:a2", "turn:x1"]),
      scopeChanged: false,
    }),
    false,
    "an off-chain previous latest Turn still records no marker",
  );
});

test("New-turn arrival baseline keeps scope and latest together across the two-phase line switch", () => {
  // Line A chain: turn:a1 -> turn:a2 -> turn:a3, with turn:a3 the latest.
  // Line B branched at turn:a3 and extended to turn:b1, so line A's latest
  // Turn is an ancestor of line B's latest and stays on line B's loaded
  // chain (a shared chain). The component drives decideArrivalRun once per
  // arrival-effect run; these are the exact two phases of a real line
  // switch, which the one-commit simulation above cannot express.
  const lineAChain = new Set(["turn:a1", "turn:a2", "turn:a3"]);
  const lineBChain = new Set(["turn:a1", "turn:a2", "turn:a3", "turn:b1"]);
  const baselineA = { campaignId: "camp:1", lineKey: "line:a", latestTurnId: "turn:a3" };

  // Phase 1: the line selection changes lineKey while the loaded page still
  // shows line A's chunks ending at the same last Turn (the replacement
  // reader fetch is in flight, so the page does not reflect the new scope).
  // The run must consume nothing: the baseline still says line A / turn:a3.
  const phase1 = decideArrivalRun({
    baseline: baselineA,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:a3",
    chainTurnIds: lineAChain,
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: false,
  });
  assert.equal(phase1.kind, "none", "phase 1 processes no arrival against the old chain");
  assert.deepEqual(phase1.baseline, baselineA, "phase 1 leaves the baseline on line A with latest turn:a3");
  assert.equal(phase1.recordMarker, false);

  // Phase 2: line B's replacement chunks arrive with a new latest Turn on
  // the shared chain. The baseline still says line A / turn:a3, so the scope
  // change records no marker even though turn:a3 is an ancestor on B.
  const phase2 = decideArrivalRun({
    baseline: phase1.baseline,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:b1",
    chainTurnIds: lineBChain,
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(phase2.kind, "arrival");
  assert.equal(phase2.scopeChanged, true, "phase 2 still sees the line A -> line B scope change");
  assert.equal(phase2.previousLatestTurnId, "turn:a3");
  assert.equal(phase2.recordMarker, false, "the shared-chain line switch records no New-turn marker");
  assert.deepEqual(phase2.baseline, {
    campaignId: "camp:1",
    lineKey: "line:b",
    latestTurnId: "turn:b1",
  });

  // Contrast: a genuine same-line append on line B still records normally.
  const appendChain = new Set([...lineBChain, "turn:b2"]);
  const append = decideArrivalRun({
    baseline: phase2.baseline,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:b2",
    chainTurnIds: appendChain,
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(append.kind, "arrival");
  assert.equal(append.scopeChanged, false);
  assert.equal(append.recordMarker, true, "a genuine same-line append still records its marker");

  // A shared-tip switch (both lines end at the same latest Turn) advances
  // the scope alone with no marker, so the next genuine append on the new
  // line still records.
  const sharedTip = decideArrivalRun({
    baseline: baselineA,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:a3",
    chainTurnIds: lineAChain,
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(sharedTip.kind, "none");
  assert.equal(sharedTip.recordMarker, false, "a shared-tip switch records no marker");
  assert.deepEqual(sharedTip.baseline, {
    campaignId: "camp:1",
    lineKey: "line:b",
    latestTurnId: "turn:a3",
  });
  const afterSharedTipAppend = decideArrivalRun({
    baseline: sharedTip.baseline,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:b1",
    chainTurnIds: lineBChain,
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(
    afterSharedTipAppend.recordMarker,
    true,
    "a genuine append after a shared-tip switch still records",
  );

  // Off-chain reconciliation within one line still records nothing: the
  // previous latest Turn left the loaded chain (a diverged head move).
  const diverged = decideArrivalRun({
    baseline: phase2.baseline,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:x1",
    chainTurnIds: new Set(["turn:a1", "turn:x1"]),
    isLiveView: true,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(diverged.kind, "arrival");
  assert.equal(diverged.recordMarker, false, "an off-chain previous latest Turn still records no marker");

  // Reading an earlier page leaves the baseline for the live page to process.
  const earlierPage = decideArrivalRun({
    baseline: phase2.baseline,
    campaignId: "camp:1",
    lineKey: "line:b",
    lastTurnId: "turn:a2",
    chainTurnIds: lineBChain,
    isLiveView: false,
    initialFramed: true,
    scopeCurrent: true,
  });
  assert.equal(earlierPage.kind, "none");
  assert.deepEqual(earlierPage.baseline, phase2.baseline);
});

test("fresh line read state before any scroll: seeded branch read prefix vs unread branch point", () => {
  const t1 = makeTurn(1);
  const t2 = makeTurn(2);
  const t3 = makeTurn(3);
  const t4 = makeTurn(4);
  const chainAll = [t1, t2, t3, t4];

  // Source line has read Turns 1-4. Branching at read Turn 4 (or earlier read Turn 3)
  // seeds that contiguous read prefix on the new line without any scroll.
  const sourceMark = { turnId: t4.id, storyPoint: t4.storyPoint, ids: [], updatedAt: 50 };
  const seedAtHead = initialBranchLineReadMark({
    chainTurns: chainAll,
    sourceReadMark: sourceMark,
    fromTurnId: t4.id,
    now: 60,
  });
  assert.deepEqual(seedAtHead, {
    turnId: t4.id,
    storyPoint: t4.storyPoint,
    ids: [],
    chainIds: [t1.id, t2.id, t3.id, t4.id],
    maxCreatedAt: t4.createdAt,
    updatedAt: 60,
  });

  const newLineChain = [t1, t2, t3, t4];
  const flagsAtHead = readTurnFlagsForChain(newLineChain, seedAtHead);
  assert.deepEqual(flagsAtHead, [true, true, true, true]);
  const seededRows = storySoFarRecapRows(newLineChain, newLineChain, seedAtHead, null);
  assert.equal(
    seededRows.every((row) => row.read && row.recap !== null),
    true,
  );
  const modelAtHead = buildWelcomeBackModel({
    chainTurns: newLineChain,
    readMark: seedAtHead,
    activeLineName: "Branch line",
    composer: emptyComposerDraft(),
    composerCanWrite: true,
  });
  assert.equal(modelAtHead?.unread, false, "no New turn block when latest Turn is already read");

  const seedAtEarlierRead = initialBranchLineReadMark({
    chainTurns: chainAll,
    sourceReadMark: sourceMark,
    fromTurnId: t3.id,
    now: 61,
  });
  assert.equal(seedAtEarlierRead?.turnId, t3.id);
  const earlierChain = [t1, t2, t3];
  assert.equal(
    storySoFarRecapRows(earlierChain, earlierChain, seedAtEarlierRead, null).every((r) => r.read),
    true,
  );

  // Branching at an UNREAD Turn 4 (source read only through Turn 2) never unlocks
  // Turns 3-4: Story so far locks them and the label is New turn, not Latest turn.
  const partialSource = { turnId: t2.id, storyPoint: t2.storyPoint, ids: [], updatedAt: 52 };
  const seedUnreadBranch = initialBranchLineReadMark({
    chainTurns: chainAll,
    sourceReadMark: partialSource,
    fromTurnId: t4.id,
    now: 62,
  });
  assert.equal(seedUnreadBranch?.turnId, t2.id);
  const unreadRows = storySoFarRecapRows(newLineChain, newLineChain, seedUnreadBranch, null);
  assert.deepEqual(
    unreadRows.map((r) => r.read),
    [true, true, false, false],
  );
  assert.equal(unreadRows[2]?.recap, null);
  assert.equal(unreadRows[3]?.recap, null);
  const modelUnread = buildWelcomeBackModel({
    chainTurns: newLineChain,
    readMark: seedUnreadBranch,
    activeLineName: "Branch line",
    composer: emptyComposerDraft(),
    composerCanWrite: true,
  });
  assert.equal(modelUnread?.unread, true);
  assert.match(modelUnread?.newTurnLabel ?? "", /^New turn/u);

  // No source read state at all: fresh line has no read anchor and locks recaps.
  assert.equal(
    initialBranchLineReadMark({
      chainTurns: chainAll,
      sourceReadMark: null,
      fromTurnId: t2.id,
    }),
    null,
  );
  assert.equal(
    storySoFarRecapRows(newLineChain, newLineChain, null, null).every((r) => !r.read && r.recap === null),
    true,
  );
});

test("draft carry across no-model correction: new head slot keeps draft, old slot cleaned, lines isolated", () => {
  const storage = installFakeLocalStorage();
  try {
    const lineADraft = { kind: "do", text: "Watch the glasshouse door from the steps" };
    const lineBDraft = { kind: "say", text: "Speak only on the second line" };
    const lineAOlder = { kind: "say", text: "Older head slot on line A" };
    saveComposerDraftForSlot(CID, LINE_A, turnId(1), lineADraft, 100);
    saveComposerDraftForSlot(CID, LINE_B, turnId(1), lineBDraft, 101);
    saveComposerDraftForSlot(CID, LINE_A, turnId(2), lineAOlder, 102);

    // Same sequence used by handleCorrectionCommitted in play.tsx.
    const corrHeadId = turnId(50);
    saveComposerDraftForSlot(CID, LINE_A, corrHeadId, lineADraft, 200);
    // During refresh the old slot still holds the draft (never flashes empty).
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, turnId(1)), lineADraft);
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, corrHeadId), lineADraft);
    clearComposerDraftForSlot(CID, LINE_A, turnId(1));

    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, corrHeadId), lineADraft);
    assert.equal(readComposerDraftForSlot(CID, LINE_A, turnId(1)), null);
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_B, turnId(1)), lineBDraft);
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, turnId(2)), lineAOlder);
  } finally {
    storage.restore();
  }

  // Pure map form of the same carry.
  let map = { v: 1, entries: [] };
  map = draftMapPut(map, {
    activeLineId: LINE_A,
    headTurnId: turnId(1),
    draft: { kind: "do", text: "Keep me" },
    updatedAt: 1,
  });
  map = draftMapPut(map, {
    activeLineId: LINE_B,
    headTurnId: turnId(1),
    draft: { kind: "say", text: "Other line" },
    updatedAt: 2,
  });
  const movedNew = draftMapPut(map, {
    activeLineId: LINE_A,
    headTurnId: turnId(60),
    draft: { kind: "do", text: "Keep me" },
    updatedAt: 3,
  });
  const moved = draftMapRemove(movedNew, LINE_A, turnId(1));
  assert.deepEqual(draftMapGet(moved, LINE_A, turnId(60)), { kind: "do", text: "Keep me" });
  assert.equal(draftMapGet(moved, LINE_A, turnId(1)), null);
  assert.deepEqual(draftMapGet(moved, LINE_B, turnId(1)), { kind: "say", text: "Other line" });

  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  const orchestrationSource = readFileSync(
    new URL("../src/client/views/use-correction-orchestration.ts", import.meta.url),
    "utf8",
  );
  assert.ok(playSource.includes("onCorrectionCommitted={handleCorrectionCommitted}"));
  const carryStart = playSource.indexOf("const handleCorrectionCommitted = useCallback(");
  assert.ok(carryStart >= 0);
  const carryEnd = playSource.indexOf("  const applyHeadMoved", carryStart);
  const carryBlock = playSource.slice(carryStart, carryEnd > carryStart ? carryEnd : carryStart + 4000);
  const saveIdx = carryBlock.indexOf("saveComposerDraftForSlot(");
  const refreshIdx = carryBlock.indexOf("const refreshed = await refreshDetail()", saveIdx);
  const clearIdx = carryBlock.indexOf("clearComposerDraftForSlot(", refreshIdx);
  assert.ok(saveIdx >= 0 && refreshIdx > saveIdx && clearIdx > refreshIdx);

  // The correction save orchestration lives in the shared hook used by both
  // the Records forms and the point-of-use drawer.
  assert.ok(orchestrationSource.includes("await onCorrectionCommitted(result.turnId)"));
  const catchIdx = orchestrationSource.indexOf(
    "} catch (error: unknown) {",
    orchestrationSource.indexOf("startCorrection(campaignId"),
  );
  const committedIdx = orchestrationSource.indexOf("await onCorrectionCommitted(result.turnId)");
  assert.ok(
    committedIdx > 0 && committedIdx < catchIdx,
    "carry runs only on committed correction, never on failure/conflict",
  );
});

test("late turn jump: scrolls on first attempt that finds target, then focuses without losing visibility", () => {
  const scroller = {
    top: 120,
    scrollTop: 0,
    calls: [],
    getBoundingClientRect() {
      return { top: this.top, bottom: this.top + 500, height: 500 };
    },
    scrollTo({ top, behavior }) {
      this.calls.push({ top, behavior });
      this.scrollTop = top;
    },
  };
  const targetNode = {
    focusedWith: [],
    focused: false,
    getBoundingClientRect() {
      // Target's document-space top is 120 + 900; once scrolled it sits at scroller.top + 24.
      const docTop = 120 + 900;
      return { top: docTop - scroller.scrollTop, bottom: docTop - scroller.scrollTop + 180 };
    },
    focus(opts) {
      this.focusedWith.push(opts);
      this.focused = true;
    },
  };

  let scrollCount = 0;
  const runStep = (attempt, target, alreadyScrolled, focusFailsOnce = false) =>
    stepTurnJump({
      attempt,
      maxAttempts: 30,
      alreadyScrolled,
      target,
      scrollTargetIntoView: (node) => {
        scrollCount += 1;
        const sr = scroller.getBoundingClientRect();
        const r = node.getBoundingClientRect();
        scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + (r.top - sr.top) - 24), behavior: "auto" });
      },
      focusArticle: true,
      safeToFocus: true,
      focusTarget: (node) => node.focus({ preventScroll: true }),
      isTargetFocused: () => {
        if (focusFailsOnce) {
          focusFailsOnce = false;
          return false;
        }
        return targetNode.focused;
      },
    });

  // Attempts 0 and 1: delayed cross-chapter target is not in DOM yet. No scroll yet.
  const s0 = runStep(0, null, false);
  assert.deepEqual(s0, { nextAction: "retry", scrolled: false, focused: false });
  assert.equal(scrollCount, 0);
  const s1 = runStep(1, null, s0.scrolled);
  assert.equal(s1.nextAction, "retry");
  assert.equal(scrollCount, 0);

  // Attempt 2: target appears late -> scroll happens now, and focus keeps visibility.
  const s2 = runStep(2, targetNode, s1.scrolled);
  assert.equal(scrollCount, 1, "scrolls on first attempt that finds target");
  assert.equal(s2.scrolled, true);
  assert.equal(s2.focused, true);
  assert.equal(s2.nextAction, "done");
  assert.deepEqual(targetNode.focusedWith, [{ preventScroll: true }]);
  const srAfter = scroller.getBoundingClientRect();
  const trAfter = targetNode.getBoundingClientRect();
  assert.ok(
    trAfter.top >= srAfter.top && trAfter.bottom <= srAfter.bottom,
    "late target ends inside scroller viewport",
  );

  // Focus retry after a scroll never re-scrolls or pulls target away.
  targetNode.focused = false;
  let callsAfter = 0;
  const firstFocusFails = stepTurnJump({
    attempt: 0,
    maxAttempts: 30,
    alreadyScrolled: false,
    target: targetNode,
    scrollTargetIntoView: () => {
      callsAfter += 1;
    },
    focusArticle: true,
    safeToFocus: true,
    focusTarget: () => {},
    isTargetFocused: () => false,
  });
  assert.deepEqual(firstFocusFails, { nextAction: "retry", scrolled: true, focused: false });
  const secondAttempt = stepTurnJump({
    attempt: 1,
    maxAttempts: 30,
    alreadyScrolled: firstFocusFails.scrolled,
    target: targetNode,
    scrollTargetIntoView: () => {
      callsAfter += 1;
    },
    focusArticle: true,
    safeToFocus: true,
    focusTarget: () => {
      targetNode.focused = true;
    },
    isTargetFocused: () => targetNode.focused,
  });
  assert.equal(callsAfter, 1, "scrolled once, never again on focus retries");
  assert.deepEqual(secondAttempt, { nextAction: "done", scrolled: true, focused: true });

  // Bounded when target never appears.
  const exhausted = runStep(30, null, false);
  assert.equal(exhausted.nextAction, "done");

  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  const jumpStart = readerSource.indexOf("const jumpToTurnOnScreen = (");
  const jumpEnd = readerSource.indexOf("const handleJumpTurn", jumpStart);
  assert.ok(jumpStart >= 0 && jumpEnd > jumpStart);
  const jumpBlock = readerSource.slice(jumpStart, jumpEnd);
  assert.ok(jumpBlock.includes("stepTurnJump<HTMLElement>({"));
  assert.equal(jumpBlock.includes("attempt === 0"), false);
});

test("Escape ownership: Welcome back ignores outside host paths, Find Escape consumption stops propagation", () => {
  const tavolaHost = { tagName: "MARINARA-CAPABILITY-TAVOLA" };
  const innerButton = { tagName: "BUTTON" };
  const outsideEngineEl = { tagName: "BUTTON", id: "engine-ctrl-k" };

  assert.equal(
    escapeEventTargetsHost(
      { key: "Escape", composedPath: () => [innerButton, tavolaHost, { tagName: "BODY" }] },
      tavolaHost,
    ),
    true,
  );
  assert.equal(
    escapeEventTargetsHost(
      { key: "Escape", composedPath: () => [outsideEngineEl, { tagName: "BODY" }, { tagName: "HTML" }] },
      tavolaHost,
    ),
    false,
    "Escape from outside Tavola host is not handled by Welcome back",
  );
  assert.equal(
    escapeEventTargetsHost({ key: "Enter", composedPath: () => [innerButton, tavolaHost] }, tavolaHost),
    false,
  );
  assert.equal(escapeEventTargetsHost({ key: "Escape" }, tavolaHost), false);

  const calls = [];
  const event = {
    key: "Escape",
    preventDefault: () => calls.push("preventDefault"),
    stopPropagation: () => calls.push("stopPropagation"),
  };
  let closed = 0;
  const consumed = handleModalEscapeKey(
    event,
    () => true,
    () => {
      closed += 1;
    },
  );
  assert.equal(consumed, true);
  assert.equal(closed, 0, "consumed Find Escape-to-clear does not close drawer");
  assert.deepEqual(calls, ["preventDefault", "stopPropagation"], "consumed Escape stops host listeners");

  calls.length = 0;
  const closedByEscape = handleModalEscapeKey(
    event,
    () => false,
    () => {
      closed += 1;
    },
  );
  assert.equal(closedByEscape, true);
  assert.equal(closed, 1);
  assert.deepEqual(calls, ["preventDefault", "stopPropagation"]);

  calls.length = 0;
  assert.equal(
    handleModalEscapeKey({ ...event, key: "Tab" }, undefined, () => {
      closed += 1;
    }),
    false,
  );
  assert.deepEqual(calls, []);
  assert.equal(closed, 1);

  const modalSurfaceSource = readFileSync(
    new URL("../src/client/ui/modal-surface.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(modalSurfaceSource.includes("handleModalEscapeKey("));
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(readerSource.includes("escapeEventTargetsHost(event, hostNode)"));
});

test("Play shell pins: scene context selector, safe Here & Now drawer, and short-phone action row styles", () => {
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  const stylesSource = readFileSync(new URL("../src/client/play-styles.ts", import.meta.url), "utf8");
  assert.ok(readerSource.includes("selectSceneContextTurn({"));
  assert.ok(readerSource.includes("resolveSafeHereDrawerTurn(currentDrawer.turnId)"));
  assert.ok(readerSource.includes("signModel({"));
  assert.ok(readerSource.includes("initialBranchLineReadMark({"));
  assert.ok(stylesSource.includes(".play-ui .return-actions .page-turn { flex-basis: auto;"));
  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(stylesSource), false);
});

test("regenerated older target and lost-node replacement never inherit read via storyPoint", () => {
  const t1 = makeTurn(1, { recap: "t1 recap" });
  const t2 = makeTurn(2, { recap: "t2 recap" });
  const t3 = makeTurn(3, { recap: "original t3 secret recap" });
  const t4 = makeTurn(4, { recap: "t4 later head recap" });
  const chain4 = [t1, t2, t3, t4];
  const readThroughT4 = advanceReadMark(null, chain4, [t1.id, t2.id, t3.id, t4.id], 1_000);
  assert.ok(readThroughT4);

  // Regenerate older t3 while later head existed: active chain is t1/t2/t3b (t4 gone).
  const t3b = makeTurn(3, {
    id: turnId(301),
    recap: "brand-new replacement t3b recap with secret phrase ZebraReplacement",
    location: "Replacement Cellar",
    createdAt: "2026-02-01T00:00:00.000Z",
  });
  const regenChain = [t1, t2, t3b];
  assert.deepEqual(readTurnFlagsForChain(regenChain, readThroughT4), [true, true, false]);
  const rows = storySoFarRecapRows(regenChain, regenChain, readThroughT4, null);
  assert.deepEqual(
    rows.map((r) => r.read),
    [true, true, false],
  );
  assert.equal(rows[2]?.recap, null);
  assert.equal(
    rows.some((r) => r.recap?.includes("ZebraReplacement")),
    false,
  );

  const pool = buildFindPool({
    chainTurns: regenChain,
    pageTurns: regenChain,
    readMark: readThroughT4,
    isLiveView: true,
  });
  assert.equal(searchFindPool(pool, "ZebraReplacement").totalMatches, 0);
  assert.equal(searchFindPool(pool, "t1 recap").totalMatches, 1);

  const wb = buildWelcomeBackModel({
    chainTurns: regenChain,
    readMark: readThroughT4,
    activeLineName: "Main line",
    composer: emptyComposerDraft(),
    composerCanWrite: true,
  });
  assert.equal(wb?.unread, true);
  assert.match(wb?.newTurnLabel ?? "", /^New turn/u);
  assert.equal(wb?.location, t2.scene.location);
  assert.equal(
    wb?.recaps.some((r) => r.turnId === t3b.id),
    false,
  );
  assert.equal(
    wb?.recaps.some((r) => r.recap.includes("ZebraReplacement")),
    false,
  );

  // Rebase on advance keeps deepest surviving read ancestor t2 as frontier.
  const rebased = advanceReadMark(readThroughT4, regenChain, [], 2_000);
  assert.equal(rebased?.turnId, t2.id);
  assert.deepEqual(readTurnFlagsForChain(regenChain, rebased), [true, true, false]);

  // Replacement chain where t4 also replaced by t4b: t1/t2 read, both replacements unread.
  const t4b = makeTurn(4, {
    id: turnId(402),
    recap: "replacement t4b",
    createdAt: "2026-02-01T00:01:00.000Z",
  });
  assert.deepEqual(readTurnFlagsForChain([t1, t2, t3b, t4b], readThroughT4), [true, true, false, false]);

  // Lost-node replacement at the same storyPoint never becomes read by storyPoint.
  const t2LostRepl = makeTurn(2, {
    id: turnId(202),
    recap: "lost-node replacement text",
    createdAt: "2026-02-01T00:02:00.000Z",
  });
  assert.deepEqual(readTurnFlagsForChain([t1, t2LostRepl], readThroughT4), [true, false]);
  const legacyWithoutChainIds = { turnId: t4.id, storyPoint: 4, ids: [t1.id], updatedAt: 5 };
  assert.deepEqual(
    readTurnFlagsForChain(regenChain, legacyWithoutChainIds),
    [true, false, false],
    "without chainIds only explicit extra IDs count, never storyPoint ordering",
  );
});

test("draft clear uses journal submission slot and preserves A->B edits, other lines, and Check again", () => {
  const submittedSlot = { activeLineId: LINE_A, headTurnId: turnId(10) };
  const action = { kind: "do", text: "Watch the quay A" };

  // Journal roundtrip with draftSlot; exact 4-key shape without it.
  const journalState = {
    requestId: "11111111-2222-4333-8444-555555555555",
    jobId: "job-9",
    expectedHeadRequestId: "11111111-2222-4333-8444-666666666666",
    action,
    draftSlot: submittedSlot,
  };
  const roundTripped = parseStoredActState(serializeActState(journalState));
  assert.deepEqual(roundTripped, journalState);
  const legacyRoundTrip = parseStoredActState(
    serializeActState({
      requestId: journalState.requestId,
      jobId: null,
      expectedHeadRequestId: null,
      action,
    }),
  );
  assert.deepEqual(Object.keys(legacyRoundTrip).sort(), [
    "action",
    "expectedHeadRequestId",
    "jobId",
    "requestId",
  ]);

  // Same slot and matching text -> clear slot and visible text.
  assert.deepEqual(
    draftCommitClearPlan(action, {
      submittedSlot,
      storedAtSubmittedSlot: { kind: "do", text: "Watch the quay A" },
      currentLineId: LINE_A,
      currentHeadTurnId: turnId(10),
      currentDraft: { kind: "do", text: "Watch the quay A" },
    }),
    { removeSubmittedDraft: true, clearComposerText: true },
  );

  // Edited A -> B on same line+head: unsubmitted B kept in storage and visible.
  assert.deepEqual(
    draftCommitClearPlan(action, {
      submittedSlot,
      storedAtSubmittedSlot: { kind: "do", text: "Watch the quay B (edited)" },
      currentLineId: LINE_A,
      currentHeadTurnId: turnId(10),
      currentDraft: { kind: "do", text: "Watch the quay B (edited)" },
    }),
    { removeSubmittedDraft: false, clearComposerText: false },
  );

  // Kind changed Say -> Do with same text: visible composer not cleared.
  assert.equal(
    draftCommitClearPlan(
      { kind: "say", text: "Watch the quay A" },
      {
        submittedSlot,
        storedAtSubmittedSlot: { kind: "do", text: "Watch the quay A" },
        currentLineId: LINE_A,
        currentHeadTurnId: turnId(10),
        currentDraft: { kind: "do", text: "Watch the quay A" },
      },
    ).clearComposerText,
    false,
  );

  // Line/head switch after submit: only submitted slot's stored draft removed;
  // current line B draft and visible composer untouched (also via Check again state).
  const storage = installFakeLocalStorage();
  try {
    saveComposerDraftForSlot(CID, LINE_A, turnId(10), { kind: "do", text: "Watch the quay A" }, 100);
    saveComposerDraftForSlot(CID, LINE_B, turnId(10), { kind: "say", text: "Line B unsent words" }, 101);
    const checkAgainStored = parseStoredActState(serializeActState(journalState));
    assert.deepEqual(checkAgainStored.draftSlot, submittedSlot);

    const plan = draftCommitClearPlan(checkAgainStored.action, {
      submittedSlot: checkAgainStored.draftSlot ?? null,
      storedAtSubmittedSlot: readComposerDraftForSlot(CID, LINE_A, turnId(10)),
      currentLineId: LINE_B,
      currentHeadTurnId: turnId(10),
      currentDraft: { kind: "say", text: "Line B unsent words" },
    });
    assert.deepEqual(plan, { removeSubmittedDraft: true, clearComposerText: false });
    clearComposerDraftForSlot(CID, LINE_A, turnId(10));
    assert.equal(readComposerDraftForSlot(CID, LINE_A, turnId(10)), null);
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_B, turnId(10)), {
      kind: "say",
      text: "Line B unsent words",
    });
  } finally {
    storage.restore();
  }

  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  assert.ok(playSource.includes("draftSlot,"));
  assert.ok(playSource.includes("state.draftSlot ?? submittedDraftSlotRef.current"));
  const applyStart = playSource.indexOf("const applyActDecision = useCallback(");
  const applyEnd = playSource.indexOf("const applyRegenerateDecision", applyStart);
  const applyBlock = playSource.slice(applyStart, applyEnd);
  const committedAt = applyBlock.indexOf('if (decision.action === "committed")');
  const terminalAt = applyBlock.indexOf('if (decision.action === "terminal")', committedAt);
  assert.ok(committedAt >= 0 && terminalAt > committedAt);
  assert.equal(
    (applyBlock.slice(0, committedAt) + applyBlock.slice(terminalAt)).includes("clearComposerDraftForSlot("),
    false,
  );
});

test("draft serializer/parser budgets agree on 64 max entries across 8 lines with astral/escaped text", () => {
  const storage = installFakeLocalStorage();
  try {
    const lines = Array.from({ length: 8 }, (_, l) => lineId(l + 10));
    const heads = Array.from({ length: 8 }, (_, h) => turnId(500 + h));
    const pattern = '🕯\\"\n\u0001harbor';
    const entries = [];
    for (let l = 0; l < 8; l += 1) {
      for (let h = 0; h < 8; h += 1) {
        const tag = `slot-${l}-${h} `;
        const filler = Array.from({ length: 300 }, () => pattern).join("");
        const text = `${tag}${filler}`;
        const idx = l * 8 + h;
        const updatedAt = l === 0 && h === 0 ? 1_000_000 : 1_000 + idx;
        entries.push({
          lineKey: lines[l],
          headTurnId: heads[h],
          kind: h % 2 === 0 ? "do" : "say",
          text,
          updatedAt,
        });
      }
    }
    assert.equal(entries.length, 64);

    const serialized = serializeStoredDraftMap({ v: 1, entries });
    assert.ok(
      serialized.length <= DRAFTS_MAX_JSON_CHARS,
      `serializer output ${serialized.length} <= budget ${DRAFTS_MAX_JSON_CHARS}`,
    );
    const parsed = parseStoredDraftMap(serialized);
    assert.ok(parsed.entries.length > 0, "parser never returns empty for serializer output");
    assert.ok(parsed.entries.length < 64, "oversize 64-astral set evicted some oldest entries");
    assert.deepEqual(
      parsed.entries.map((e) => e.updatedAt).sort((a, b) => b - a),
      parsed.entries.map((e) => e.updatedAt),
      "entries stay ordered newest-first",
    );
    const minKeptUpdatedAt = Math.min(...parsed.entries.map((e) => e.updatedAt));
    for (const entry of entries) {
      if (entry.updatedAt < minKeptUpdatedAt) {
        assert.equal(draftMapGet(parsed, entry.lineKey, entry.headTurnId), null, "older entry evicted first");
      }
    }

    // Simulate real storage seam across 8 lines with 64 entries then reload + next save.
    // Save oldest first and newest active slot (slot-0-0, updatedAt 1_000_000) last.
    const byAgeAsc = entries.slice().sort((a, b) => a.updatedAt - b.updatedAt);
    let now = 1_000_100;
    for (const entry of byAgeAsc) {
      saveComposerDraftForSlot(
        CID,
        entry.lineKey,
        entry.headTurnId,
        { kind: entry.kind, text: entry.text },
        entry.updatedAt,
      );
    }
    const activeText = readComposerDraftForSlot(CID, lines[0], heads[0])?.text ?? null;
    assert.ok(activeText && activeText.startsWith("slot-0-0 "), "active newest draft readable before reload");
    const storedRaw = storage.mem.get(`tavola:drafts:v1:${CID}`);
    assert.ok(typeof storedRaw === "string" && storedRaw.length <= DRAFTS_MAX_JSON_CHARS);

    // Reload (drop mirror) then next save: never wipes to empty and keeps active draft.
    resetLocalStateMirror();
    const activeTextAfterReload = readComposerDraftForSlot(CID, lines[0], heads[0])?.text ?? null;
    assert.equal(activeTextAfterReload, activeText, "newest draft survives reload roundtrip");
    const beforeNextSave = parseStoredDraftMap(storedRaw ?? null).entries.length;
    assert.ok(beforeNextSave > 1, "full-budget set keeps multiple drafts after reload");

    saveComposerDraftForSlot(
      CID,
      lines[1],
      heads[1],
      { kind: "say", text: "next save after full budget" },
      ++now,
    );
    const afterNext = parseStoredDraftMap(storage.mem.get(`tavola:drafts:v1:${CID}`) ?? null).entries;
    assert.ok(afterNext.length > 1, "next save does not overwrite budgeted map with a tiny map");
    assert.equal(readComposerDraftForSlot(CID, lines[1], heads[1])?.text, "next save after full budget");
    assert.equal((storage.mem.get(`tavola:drafts:v1:${CID}`) ?? "").length <= DRAFTS_MAX_JSON_CHARS, true);
  } finally {
    storage.restore();
  }
});

test("cross-tab read state never regresses fresh-then-stale and merges after reload", () => {
  const storage = installFakeLocalStorage();
  const t1 = makeTurn(1);
  const t2 = makeTurn(2);
  const t3 = makeTurn(3);
  const t4 = makeTurn(4);
  const t5 = makeTurn(5);
  const chain = [t1, t2, t3, t4, t5];
  try {
    // Writer A (fresh tab 1) reads through t4.
    resetLocalStateMirror();
    const markA = advanceReadMark(null, chain, [t1.id, t2.id, t3.id, t4.id], 1_000);
    writeLineReadMark(CID, LINE_A, markA, chain, 1_000);

    // Independent Writer B (tab 2 with stale in-memory t2 mark) writes stale state.
    resetLocalStateMirror();
    const staleB = {
      turnId: t2.id,
      storyPoint: t2.storyPoint,
      ids: [],
      chainIds: [t1.id, t2.id],
      updatedAt: 500,
    };
    writeLineReadMark(CID, LINE_A, staleB, chain, 2_000);

    // Reload (fresh mirror) reads latest stored state: t1..t4 still read, never t2-only.
    resetLocalStateMirror();
    const storedAfterStaleWrite = readLineReadMark(CID, LINE_A);
    assert.deepEqual(readTurnFlagsForChain(chain, storedAfterStaleWrite), [true, true, true, true, false]);

    // Writer B advances to t5 first; then Writer A with stale t3 mark merges monotonically.
    writeLineReadMark(
      CID,
      LINE_A,
      advanceReadMark(storedAfterStaleWrite, chain, [t5.id], 3_000),
      chain,
      3_000,
    );
    resetLocalStateMirror();
    const staleFromA = advanceReadMark(null, chain, [t1.id, t2.id, t3.id], 2_500);
    const mergedBack = writeLineReadMark(CID, LINE_A, staleFromA, chain, 4_000);
    assert.ok(mergedBack);
    resetLocalStateMirror();
    const afterReload = readLineReadMark(CID, LINE_A);
    assert.equal(afterReload?.turnId, t5.id, "frontier never regresses to t3 after t5 was read");
    assert.deepEqual(readTurnFlagsForChain(chain, afterReload), [true, true, true, true, true]);

    // Pure mergeReadLineMarks unions both writers' reads monotonically (frontier
    // advances to deepest read, absorbing intervening chain positions).
    const m1 = { turnId: t3.id, storyPoint: 3, ids: [], chainIds: [t1.id, t2.id, t3.id], updatedAt: 10 };
    const m2 = { turnId: t2.id, storyPoint: 2, ids: [t4.id], chainIds: [t1.id, t2.id], updatedAt: 11 };
    const unionMark = mergeReadLineMarks(chain, m1, m2, 12);
    assert.deepEqual(readTurnFlagsForChain(chain, unionMark), [true, true, true, true, false]);
  } finally {
    storage.restore();
  }
});

test("correction projection feeds Find, Story so far, Welcome back, and person pools on base Turn id", () => {
  const t1 = makeTurn(1, { location: "Old dock", recap: "Recap one unchanged" });
  const t2 = makeTurn(2, {
    location: "Old dock",
    recap: "Immutable base recap for t2",
    people: [{ id: "npc:9", known: true, name: "Old Name", label: "Old Name", role: "Dock hand" }],
  });
  const baseTurns = [t1, t2];
  const headTurnView = {
    kind: "correction",
    id: turnId(900),
    parentId: t2.id,
    storyPoint: t2.storyPoint,
    stateAfter: {
      scene: {
        location: "Corrected Lantern Hall",
        presentIds: ["player", "npc:9"],
        time: { day: 2, part: "afternoon" },
      },
      npcs: [
        {
          id: "npc:9",
          name: "Corrected Keeper Zara",
          knownToPlayer: true,
          status: "active",
          role: "Hall keeper",
        },
      ],
      quests: [],
      facts: [
        {
          id: "fact:c1",
          text: "Corrected fact uniqueQuartzKey is real",
          kind: "clue",
          status: "active",
          due: null,
        },
      ],
      story: { number: 1, chapter: 1, chapters: 2, ended: false },
    },
  };
  const liveCurrent = liveCurrentReaderProjection(t2, headTurnView, { tipConfirmedCurrent: true });
  const projected = baseTurnsWithLiveCurrentProjection(baseTurns, t2, headTurnView, liveCurrent);
  const projT2 = projected[1];
  assert.ok(projT2);
  assert.equal(projT2.id, t2.id, "base Turn ID preserved");
  assert.equal(projT2.storyPoint, t2.storyPoint, "base storyPoint preserved");
  assert.equal(projT2.recap, t2.recap, "immutable recap preserved");
  assert.equal(projT2.prose, t2.prose, "immutable prose preserved");
  assert.equal(projT2.chapterCard, t2.chapterCard, "chapter card reference preserved");
  assert.equal(projT2.scene.location, "Corrected Lantern Hall");
  assert.ok(projT2.hereNow.people.some((p) => p.label === "Corrected Keeper Zara"));

  const readMark = advanceReadMark(null, baseTurns, [t1.id, t2.id], 1_000);
  const rows = storySoFarRecapRows(projected, projected, readMark, null);
  assert.equal(rows[1]?.recap, "Immutable base recap for t2");
  assert.ok(rows[1]?.meta.includes("Corrected Lantern Hall"));

  const pool = buildFindPool({
    chainTurns: projected,
    pageTurns: projected,
    readMark,
    isLiveView: true,
  });
  assert.ok(pool.learned.some((item) => item.text.includes("uniqueQuartzKey")));
  assert.ok(pool.people.some((item) => item.text === "Corrected Keeper Zara"));
  const personItem = pool.people.find((item) => item.text === "Corrected Keeper Zara");
  assert.equal(personItem?.action.turnId, t2.id, "person result resolves on base Turn id");
  assert.ok(!pool.people.some((item) => item.text === "Old Name"));

  const wb = buildWelcomeBackModel({
    chainTurns: projected,
    readMark,
    activeLineName: null,
    composer: emptyComposerDraft(),
    composerCanWrite: true,
  });
  assert.equal(wb?.location, "Corrected Lantern Hall");
  assert.ok(wb?.people.some((p) => p.label === "Corrected Keeper Zara"));
  assert.ok(wb?.recaps.some((r) => r.recap === "Immutable base recap for t2"));

  // Without unread leak: when base t2 is unread, Find people/facts exclude it and
  // Welcome back stays on read anchor t1 with New turn label and no unread facts.
  const readOnlyT1 = advanceReadMark(null, baseTurns, [t1.id], 900);
  const unreadPool = buildFindPool({
    chainTurns: projected,
    pageTurns: projected,
    readMark: readOnlyT1,
    isLiveView: true,
  });
  assert.equal(searchFindPool(unreadPool, "uniqueQuartzKey").totalMatches, 0);
  assert.equal(searchFindPool(unreadPool, "Corrected Keeper Zara").totalMatches, 0);
  const wbUnread = buildWelcomeBackModel({
    chainTurns: projected,
    readMark: readOnlyT1,
    activeLineName: null,
    composer: emptyComposerDraft(),
    composerCanWrite: true,
  });
  assert.equal(wbUnread?.unread, true);
  assert.equal(wbUnread?.location, "Old dock");
  assert.ok(!wbUnread?.people.some((p) => p.label === "Corrected Keeper Zara"));

  const instantTurn = {
    ...t2,
    id: turnId(901),
    request: { ...t2.request, action: { kind: "do", text: "Cross the flooded stair" } },
  };
  const streamTurns = projectReaderTurns([t2, instantTurn], new Map([[t2.id, projT2]]));
  assert.equal(streamTurns.length, 2, "stream keeps the concealed instant Turn");
  assert.equal(streamTurns[0]?.scene.location, "Corrected Lantern Hall", "stream keeps corrected scene");
  assert.deepEqual(
    streamTurns[1]?.request.action,
    { kind: "do", text: "Cross the flooded stair" },
    "stream projection preserves the instant action for the staged card",
  );

  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(
    readerSource.includes(
      "baseTurnsWithLiveCurrentProjection(allTurns, latestReaderTurn, headTurnView, liveCurrentTurn)",
    ),
  );
  assert.ok(readerSource.includes("chainTurns={projectedSourceTurns}"));
  assert.ok(readerSource.includes("{streamDisplayPageTurns.map((turn, index) => renderTurn(turn, index))}"));
  assert.equal(
    readerSource.includes("{currentPage.turns.map((turn, index) => renderTurn(turn, index))}"),
    false,
  );
});

test("Find searches all >2000 loaded recaps with unique oldest match and honest partial scope", () => {
  const total = 2_300;
  const manyTurns = Array.from({ length: total }, (_, i) =>
    makeTurn(i + 1, {
      recap: i === 0 ? "OnlyOldestQuartzPhrase appears once" : `Harbor ledger routine recap ${i + 1}`,
    }),
  );
  const readMark = advanceReadMark(
    null,
    manyTurns,
    manyTurns.map((t) => t.id),
    5_000,
  );
  const pool = buildFindPool({
    chainTurns: manyTurns,
    pageTurns: manyTurns.slice(-25),
    readMark,
    isLiveView: true,
  });
  assert.equal(pool.searchedRecaps, total);
  assert.equal(pool.recaps.length, total, "no newest-2000 discard drops older loaded recaps");
  assert.equal(pool.oldestSearchedStoryPoint, 1);

  const oldestOnly = searchFindPool(pool, "OnlyOldestQuartzPhrase");
  assert.equal(oldestOnly.totalMatches, 1, "unique match in oldest recap is found");
  assert.equal(oldestOnly.groups[0]?.items[0]?.action.turnId, manyTurns[0]?.id);

  const common = searchFindPool(pool, "Harbor ledger routine recap");
  assert.equal(common.groups[0]?.total, total - 1, "honest total count over all loaded recaps");
  assert.equal(common.groups[0]?.items.length, MAX_FIND_RESULTS_PER_GROUP, "group row cap kept");
  assert.equal(common.truncated, true);

  const partialText = findPartialScopeText({
    searchedRecaps: pool.searchedRecaps,
    reachedPageTurnCount: pool.reachedPageTurnCount,
    oldestSearchedStoryPoint: 5,
  });
  assert.ok(partialText.includes("2,300") || partialText.includes("2300"));
  assert.ok(partialText.includes("Story point 5"));
  assert.ok(partialText.includes("omitted") || partialText.includes("before Story point 5"));

  const soFarSource = readFileSync(new URL("../src/client/views/story-so-far.tsx", import.meta.url), "utf8");
  assert.ok(soFarSource.includes('data-testid="find-partial-note"'));
  assert.ok(soFarSource.includes('data-testid="find-load-older"'));
  assert.ok(soFarSource.includes('data-testid="find-empty-scope"'));
});

test("rail Due line uses sceneBarTurn so unread due records stay hidden until Turn is read", () => {
  const anchor = makeTurn(1, { location: "Archive Reading Desk" });
  anchor.hereNow.learned = [];
  const unreadLatest = makeTurn(2, { location: "Thornwick Glasshouse" });
  unreadLatest.hereNow.learned = [
    {
      id: "fact:due1",
      text: "Meet Corwin Larkspur at Thornwick Glasshouse for the glasshouse ledger receipt.",
      kind: "promise",
      due: { day: 11, part: "morning" },
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(readerDueLine(anchor), null, "read anchor has no due line");
  const unreadDueText = readerDueLine(unreadLatest);
  assert.ok(unreadDueText && unreadDueText.includes("Corwin Larkspur"));

  const whileUnread = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: true,
    preferredTurn: unreadLatest,
    lastReadTurn: anchor,
  });
  assert.equal(readerDueLine(whileUnread), null, "rail Due line empty while latest is unread");

  const afterRead = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: false,
    preferredTurn: unreadLatest,
    lastReadTurn: anchor,
  });
  assert.ok(readerDueLine(afterRead)?.includes("Corwin Larkspur"), "due appears once Turn read");

  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(readerSource.includes("readerDueLine(sceneBarTurn)"));
  assert.equal(readerSource.includes("readerDueLine(currentLiveForUi ?? latestReaderTurn)"), false);
});

test("platform Load earlier keeps strict click and response-backed advancement checks", () => {
  // Guard the strict load-earlier pattern in cp6-integrations.mjs. The pattern
  // moved here from cp3-bands.mjs when the roll-band proof was rewritten to
  // use deterministic fixtures, then from cp6-look-hints.mjs when the CP6 proof
  // split into independently selectable steps.
  const src = readFileSync(
    new URL("../scripts/platform/flows/cp6-integrations.mjs", import.meta.url),
    "utf8",
  );
  const start = src.indexOf("// Click real Load earlier turns");
  const end = src.indexOf("// Positive control:", start);
  assert.ok(start >= 0 && end > start, "load-earlier block exists in cp6-integrations.mjs");
  const block = src.slice(start, end);
  // Strict click: one click, no error swallowing.
  assert.ok(block.includes("await cElement.locator('[data-testid=\"load-earlier-turns\"]').click();"));
  assert.equal(block.includes(".catch(() => undefined)"), false);
  // Advancement: article count must genuinely grow, never a vacuous pass.
  assert.ok(block.includes("count()) > articlesBefore"));
  assert.equal(block.includes("return !state.present || !state.disabled;"), false);
  // Settled state: the button unmounts after the earlier chunk is exhausted.
  assert.ok(block.includes("older cursor exhausted"));
  assert.ok(block.includes(".count()) === 0"));
  // Request-backed: exactly one earlier-chunk reader request is counted.
  assert.ok(block.includes("chapterReaderServedEarlier, 1"));
});

test("unread Story so far metadata and Places never expose unread location or time (no-spoiler over r20)", () => {
  const t1 = makeTurn(1, { location: "Archive Reading Desk" });
  const t2 = makeTurn(2, { location: "Thornwick Glasshouse" });
  const chain = [t1, t2];
  const readMark = advanceReadMark(null, chain, [t1.id], 1_000);
  const rows = storySoFarRecapRows(chain, chain, readMark, null);
  assert.equal(rows[0]?.read, true);
  assert.ok(rows[0]?.meta.includes("Archive Reading Desk"));
  assert.equal(rows[1]?.read, false);
  assert.equal(rows[1]?.meta, `Story point ${t2.storyPoint}`);
  assert.equal(rows[1]?.recap, null);
  assert.equal(rows[1]?.meta.includes("Thornwick"), false);

  const readOnlyPageTurns = chain.filter((turn) => rows.find((r) => r.turnId === turn.id)?.read);
  const runs = placeRunsForTurns(readOnlyPageTurns);
  assert.equal(
    runs.some((run) => run.location === "Thornwick Glasshouse"),
    false,
  );
  assert.equal(
    runs.some((run) => run.location === "Archive Reading Desk"),
    true,
  );

  const soFarSource = readFileSync(new URL("../src/client/views/story-so-far.tsx", import.meta.url), "utf8");
  assert.ok(soFarSource.includes("page.turns.filter((turn) => readRowIds.has(turn.id))"));
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.equal(
    (readerSource.match(/pageTurns=\{readPageTurnsForRail\}/gu) ?? []).length,
    2,
    "both rail RailBook instances receive read-only Places pageTurns",
  );
});

test("100-Turn chain regeneration beyond MAX_READ_CHAIN_IDS keeps surviving reads and new replacement unread", () => {
  const chain100 = Array.from({ length: 100 }, (_, i) => makeTurn(i + 1));
  const mark = advanceReadMark(
    null,
    chain100,
    chain100.map((t) => t.id),
    10_000,
  );
  assert.ok(mark && mark.chainIds.length === 24);

  // Regenerate t50 (50 positions behind the old frontier t100, beyond chainIds).
  const t50b = makeTurn(50, {
    id: turnId(950),
    recap: "Replacement passage OnlyRegenToken after target 50",
    location: "Replacement Workshop Hall",
    createdAt: "2026-02-05T12:00:00.000Z",
  });
  const newChain = [...chain100.slice(0, 49), t50b];
  const expectedFlags = [...Array.from({ length: 49 }, () => true), false];
  assert.deepEqual(readTurnFlagsForChain(newChain, mark), expectedFlags);
  assert.equal(readTurnFlagsForChain(newChain, mark)[0], true, "t1 stays read");
  assert.equal(readTurnFlagsForChain(newChain, mark)[1], true, "t2 stays read");

  const rows = storySoFarRecapRows(newChain, newChain, mark, null);
  assert.equal(rows[49]?.read, false);
  assert.equal(rows[49]?.recap, null);
  assert.equal(rows[49]?.meta, "Story point 50");
  assert.equal(rows[49]?.meta.includes("Replacement Workshop Hall"), false);
  assert.equal(
    rows.slice(0, 49).every((r) => r.read && r.recap !== null),
    true,
  );

  const pool = buildFindPool({
    chainTurns: newChain,
    pageTurns: newChain,
    readMark: mark,
    isLiveView: true,
  });
  assert.equal(searchFindPool(pool, "OnlyRegenToken").totalMatches, 0);

  // Storage roundtrip keeps watermark and chainIds and identical flags.
  const roundTrip = parseStoredReadState(serializeStoredReadState({ v: 1, lines: { [LINE_A]: mark } })).lines[
    LINE_A
  ];
  assert.ok(roundTrip);
  assert.equal(roundTrip?.maxCreatedAt, mark.maxCreatedAt);
  assert.deepEqual(readTurnFlagsForChain(newChain, roundTrip), expectedFlags);
  const serializedOne = serializeStoredReadState({ v: 1, lines: { [LINE_A]: roundTrip } });
  assert.ok(serializedOne.length < 2_000, `single mark stays compact: ${serializedOne.length}`);

  // Identical createdAt tie with watermark never marks replacement read (strict < at tie).
  const tieReplacement = makeTurn(50, {
    id: turnId(951),
    recap: "Same-timestamp replacement",
    createdAt: mark.maxCreatedAt,
  });
  assert.deepEqual(readTurnFlagsForChain([...chain100.slice(0, 49), tieReplacement], mark), expectedFlags);
});

test("correction draft carry reconciliation after deferred refresh handles A->B and independent new edits", () => {
  const H0 = turnId(100);
  const C1 = turnId(101);
  const A = { kind: "do", text: "Draft A before correction refresh" };
  const B = { kind: "do", text: "Draft B edited while refresh awaited" };

  const storage = installFakeLocalStorage();
  try {
    // Pre-refresh copy of A to new head slot, then user edits A->B on old slot during await.
    saveComposerDraftForSlot(CID, LINE_A, H0, A, 10);
    saveComposerDraftForSlot(CID, LINE_A, C1, A, 11);
    saveComposerDraftForSlot(CID, LINE_A, H0, B, 12);

    // After refresh re-read both slots and reconcile.
    const plan = correctionDraftCarryReconcile({
      capturedDraft: A,
      oldSlotDraft: readComposerDraftForSlot(CID, LINE_A, H0),
      newSlotDraft: readComposerDraftForSlot(CID, LINE_A, C1),
      applyVisibleDraft: true,
    });
    assert.equal(plan.setNewDraft, true);
    assert.equal(plan.clearOldDraft, true);
    assert.deepEqual(plan.visibleDraft, B);
    if (plan.setNewDraft && plan.newDraftValue) {
      saveComposerDraftForSlot(CID, LINE_A, C1, plan.newDraftValue, 13);
    }
    if (plan.clearOldDraft) clearComposerDraftForSlot(CID, LINE_A, H0);
    assert.deepEqual(readComposerDraftForSlot(CID, LINE_A, C1), B);
    assert.equal(readComposerDraftForSlot(CID, LINE_A, H0), null);
  } finally {
    storage.restore();
  }

  // Old cleared during refresh removes our stale A copy at new slot only.
  const clearedPlan = correctionDraftCarryReconcile({
    capturedDraft: A,
    oldSlotDraft: null,
    newSlotDraft: A,
    applyVisibleDraft: true,
  });
  assert.deepEqual(clearedPlan, {
    setNewDraft: false,
    newDraftValue: null,
    clearNewDraft: true,
    clearOldDraft: false,
    visibleDraft: { kind: A.kind, text: "" },
  });

  // Independent edit D at new slot is not overwritten; B at old slot is kept too.
  const D = { kind: "say", text: "Independent edit at new slot" };
  const bothEdited = correctionDraftCarryReconcile({
    capturedDraft: A,
    oldSlotDraft: B,
    newSlotDraft: D,
    applyVisibleDraft: true,
  });
  assert.deepEqual(bothEdited, {
    setNewDraft: false,
    newDraftValue: null,
    clearNewDraft: false,
    clearOldDraft: false,
    visibleDraft: D,
  });

  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  const idx = playSource.indexOf("const handleCorrectionCommitted = useCallback(");
  const block = playSource.slice(idx, idx + 3500);
  const refreshIdx = block.indexOf("const refreshed = await refreshDetail()");
  assert.ok(refreshIdx >= 0);
  assert.ok(
    block.indexOf("readComposerDraftForSlot(campaignId, activeLineId, fromHeadTurnId)", refreshIdx) >
      refreshIdx,
  );
  assert.ok(
    block.indexOf("readComposerDraftForSlot(campaignId, activeLineId, nextHeadTurnId)", refreshIdx) >
      refreshIdx,
  );
  assert.ok(block.includes("correctionDraftCarryReconcile({"));
});

test("ordinary commit clears matching visible draft when stored draft is null without deleting stored edits", () => {
  const action = { kind: "do", text: "Pull the lever once" };
  const submittedSlot = { activeLineId: LINE_A, headTurnId: turnId(7) };

  assert.deepEqual(
    draftCommitClearPlan(action, {
      submittedSlot,
      storedAtSubmittedSlot: null,
      currentLineId: LINE_A,
      currentHeadTurnId: turnId(7),
      currentDraft: { kind: "do", text: "Pull the lever once" },
    }),
    { removeSubmittedDraft: false, clearComposerText: true },
  );

  assert.deepEqual(
    draftCommitClearPlan(action, {
      submittedSlot,
      storedAtSubmittedSlot: null,
      currentLineId: LINE_A,
      currentHeadTurnId: turnId(7),
      currentDraft: { kind: "do", text: "Different newer visible text" },
    }),
    { removeSubmittedDraft: false, clearComposerText: false },
  );

  assert.deepEqual(
    draftCommitClearPlan(action, {
      submittedSlot,
      storedAtSubmittedSlot: { kind: "do", text: "Newer stored edit B" },
      currentLineId: LINE_A,
      currentHeadTurnId: turnId(7),
      currentDraft: { kind: "do", text: "Pull the lever once" },
    }),
    { removeSubmittedDraft: false, clearComposerText: false },
  );
});

// ---------------------------------------------------------------------------
// Item 4: phone action bar (A2) pure rules.
// ---------------------------------------------------------------------------

test("phone bar ramp is max(300px, 1.5x growth)", () => {
  assert.equal(phoneBarRampPx(0), PHONE_BAR_RAMP_MIN_PX);
  assert.equal(phoneBarRampPx(100), PHONE_BAR_RAMP_MIN_PX);
  assert.equal(phoneBarRampPx(200), PHONE_BAR_RAMP_MIN_PX);
  assert.equal(phoneBarRampPx(201), 301.5);
  assert.equal(phoneBarRampPx(400), 600);
});

test("phone bar at-end release extra is the approved 48px", () => {
  assert.equal(PHONE_BAR_END_RELEASE_EXTRA_PX, 48);
});

test("phone bar scroll progress: p rises only as the end approaches the compact top", () => {
  const ramp = 300;
  // End one ramp below the compact top: p = 0.
  assert.equal(phoneBarScrollProgress({ storyEndBelowCompactTopPx: 300, rampPx: ramp }), 0);
  // End at the compact top: p = 1.
  assert.equal(phoneBarScrollProgress({ storyEndBelowCompactTopPx: 0, rampPx: ramp }), 1);
  // End above the compact top: p stays 1.
  assert.equal(phoneBarScrollProgress({ storyEndBelowCompactTopPx: -50, rampPx: ramp }), 1);
  // Mid-ramp.
  assert.equal(phoneBarScrollProgress({ storyEndBelowCompactTopPx: 150, rampPx: ramp }), 0.5);
  // Monotonic: scrolling down (end moves up, x decreases) only raises p.
  let prev = -1;
  for (let x = 300; x >= -50; x -= 10) {
    const p = phoneBarScrollProgress({ storyEndBelowCompactTopPx: x, rampPx: ramp });
    assert.ok(p >= prev, `p must not fall while scrolling down (x=${x})`);
    prev = p;
  }
  // Scrolling up (x increases) only lowers p.
  prev = 2;
  for (let x = -50; x <= 300; x += 10) {
    const p = phoneBarScrollProgress({ storyEndBelowCompactTopPx: x, rampPx: ramp });
    assert.ok(p <= prev, `p must not rise while scrolling up (x=${x})`);
    prev = p;
  }
});

test("phone bar inert thresholds: open inert below 0.2, strip inert above 0.8", () => {
  assert.deepEqual(phoneBarInertState(0), { openInert: true, stripInert: false });
  assert.deepEqual(phoneBarInertState(0.19), { openInert: true, stripInert: false });
  assert.deepEqual(phoneBarInertState(0.2), { openInert: false, stripInert: false });
  assert.deepEqual(phoneBarInertState(0.5), { openInert: false, stripInert: false });
  assert.deepEqual(phoneBarInertState(0.8), { openInert: false, stripInert: false });
  assert.deepEqual(phoneBarInertState(0.81), { openInert: false, stripInert: true });
  assert.deepEqual(phoneBarInertState(1), { openInert: false, stripInert: true });
  assert.equal(PHONE_BAR_OPEN_INERT_BELOW, 0.2);
  assert.equal(PHONE_BAR_STRIP_INERT_ABOVE, 0.8);
});

test("phone bar target p: busy forces compact, textarea focus pins open", () => {
  const followState = initialPhoneBarState();
  // Busy forces p=0 regardless of mode.
  assert.equal(
    phoneBarTargetP({
      state: { ...followState, mode: "pinned" },
      busy: true,
      textareaFocused: false,
      scrollProgress: 1,
    }),
    0,
  );
  // Textarea focus pins p=1.
  assert.equal(
    phoneBarTargetP({ state: followState, busy: false, textareaFocused: true, scrollProgress: 0 }),
    1,
  );
  // Follow mode tracks scroll progress.
  assert.equal(
    phoneBarTargetP({ state: followState, busy: false, textareaFocused: false, scrollProgress: 0.5 }),
    0.5,
  );
  // Pinned mode is p=1.
  assert.equal(
    phoneBarTargetP({
      state: { ...followState, mode: "pinned" },
      busy: false,
      textareaFocused: false,
      scrollProgress: 0,
    }),
    1,
  );
  // Hidden mode is p=0.
  assert.equal(
    phoneBarTargetP({
      state: { ...followState, mode: "hidden" },
      busy: false,
      textareaFocused: false,
      scrollProgress: 1,
    }),
    0,
  );
});

// Geometry model mirroring phoneBarScrollProgressNow: with bar growth G and
// the stream's bottom inset I (PHONE_BAR_END_RELEASE_EXTRA_PX = 48, matching
// the approved prototype geometry), the story end sits G+I px above the
// compact bar top at the open-bar bottom. d is px scrolled UP from the
// open-bar bottom, so x = -(G+I) + d and p = clamp((ramp - x) / ramp).
// The compact-bar bottom (reachable after Hide clamps the scroll) sits at
// d = G, where x = -I.
function endGeometry({ growth, inset, ramp }) {
  const xAt = (d) => -(growth + inset) + d;
  const progressAt = (d) => phoneBarScrollProgress({ storyEndBelowCompactTopPx: xAt(d), rampPx: ramp });
  return { xAt, progressAt };
}

test("phone bar state machine: strip tap pins, 56px deliberate up-scroll releases to follow", () => {
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: 1000 } });
  assert.equal(state.mode, "pinned");
  assert.equal(state.lastScrollTop, 1000);
  assert.equal(state.upRunPx, 0);

  // 40px deliberate up: accumulation below the 56px threshold.
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 960, scrollProgress: 1 } });
  assert.equal(state.mode, "pinned");
  assert.equal(state.upRunPx, 40);
  // 80px total: released to follow. At the real end follow's own clamping
  // keeps p=1 (tested geometrically below); mid-story it lowers at once.
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 920, scrollProgress: 0.9 } });
  assert.equal(state.mode, "follow");
  assert.equal(state.upRunPx, 0);
});

test("phone bar state machine: programmatic upward movement never releases the pin", () => {
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: 1000 } });
  // A programmatic jump upward (rail jump, position restore) of 300px arrives
  // as scroll-position syncs, not gestures: the pin holds and nothing
  // accumulates toward the 56px release.
  for (const scrollTop of [900, 800, 700]) {
    state = phoneBarReduce({ state, event: { kind: "scroll-position", scrollTop } });
    assert.equal(state.mode, "pinned");
    assert.equal(state.upRunPx, 0);
  }
  assert.equal(state.lastScrollTop, 700);
  // The next DELIBERATE 40px up-scroll is measured from the synced position,
  // not from the stale pinned position: upRun is 40, not 340.
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 660, scrollProgress: 0.5 } });
  assert.equal(state.mode, "pinned");
  assert.equal(state.upRunPx, 40);
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 620, scrollProgress: 0.4 } });
  assert.equal(state.mode, "follow");
});

test("phone bar at the real end: p stays 1 through growth+inset, then lowers over the ramp with no snap at release", () => {
  const growth = 200;
  const inset = PHONE_BAR_END_RELEASE_EXTRA_PX; // 48, the approved at-end extra
  const ramp = phoneBarRampPx(growth); // max(300, 1.5*200) = 300
  const geo = endGeometry({ growth, inset, ramp });
  const scrollTopAt = (d) => 10_000 - d; // open-bar bottom at scrollTop 10_000

  // Player at the open-bar bottom: the end is growth+inset above the compact
  // top, so follow p is clamped at 1.
  assert.equal(geo.progressAt(0), 1);
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: scrollTopAt(0) } });
  assert.equal(state.mode, "pinned");
  assert.equal(
    phoneBarTargetP({ state, busy: false, textareaFocused: false, scrollProgress: geo.progressAt(0) }),
    1,
  );

  // Deliberate 40px wheel steps up. Release fires on the second step (80px).
  let previousP = 1;
  for (const d of [40, 80]) {
    state = phoneBarReduce({
      state,
      event: { kind: "scroll", scrollTop: scrollTopAt(d), scrollProgress: geo.progressAt(d) },
    });
    const p = phoneBarTargetP({
      state,
      busy: false,
      textareaFocused: false,
      scrollProgress: geo.progressAt(d),
    });
    // No snap from p=1 to the ordinary follow value at handoff: at d=80 the
    // end is still above the compact top, so follow p is still exactly 1.
    assert.equal(p, 1, `p must stay 1 at d=${d}`);
    previousP = p;
  }
  assert.equal(state.mode, "follow");

  // p remains 1 through exactly growth+48px of end movement from the
  // open-bar bottom (the design's approved at-end hold), then lowers
  // gradually over the ramp with no snap.
  assert.equal(geo.progressAt(growth + inset), 1);
  assert.equal(geo.progressAt(growth + inset + 150), 0.5);
  assert.equal(geo.progressAt(growth + inset + ramp), 0);
  let lastP = 1;
  for (let d = 80; d <= growth + inset + ramp; d += 40) {
    const p = geo.progressAt(d);
    assert.ok(p <= lastP + 1e-9, `p must not rise while scrolling up (d=${d})`);
    assert.ok(lastP - p <= 40 / ramp + 1e-9, `p lowers gradually over the ramp (d=${d})`);
    lastP = p;
  }
});

test("phone bar mid-story release lowers at once", () => {
  const growth = 200;
  const inset = PHONE_BAR_END_RELEASE_EXTRA_PX;
  const ramp = phoneBarRampPx(growth);
  const geo = endGeometry({ growth, inset, ramp });
  const scrollTopAt = (d) => 10_000 - d;
  // Pin mid-ramp where the strip is still tappable (p <= 0.8): d=400 gives
  // x=136, p=(300-136)/300 ~ 0.55.
  const pinD = 400;
  assert.ok(geo.progressAt(pinD) <= 0.8);
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: scrollTopAt(pinD) } });
  assert.equal(
    phoneBarTargetP({ state, busy: false, textareaFocused: false, scrollProgress: geo.progressAt(pinD) }),
    1,
  );
  // 80px deliberate up: release hands off to follow, which lowers at once to
  // the actual end position (no end hold mid-story).
  state = phoneBarReduce({
    state,
    event: { kind: "scroll", scrollTop: scrollTopAt(pinD + 40), scrollProgress: geo.progressAt(pinD + 40) },
  });
  state = phoneBarReduce({
    state,
    event: { kind: "scroll", scrollTop: scrollTopAt(pinD + 80), scrollProgress: geo.progressAt(pinD + 80) },
  });
  assert.equal(state.mode, "follow");
  const p = phoneBarTargetP({
    state,
    busy: false,
    textareaFocused: false,
    scrollProgress: geo.progressAt(pinD + 80),
  });
  assert.ok(p < 0.6, `mid-story release lowers at once (p=${p})`);
  assert.equal(p, geo.progressAt(pinD + 80));
});

test("phone bar Hide keeps the bar down at the end until the player leaves and returns; reopen pins again", () => {
  const growth = 200;
  const inset = PHONE_BAR_END_RELEASE_EXTRA_PX;
  const ramp = phoneBarRampPx(growth);
  const geo = endGeometry({ growth, inset, ramp });
  const scrollTopAt = (d) => 10_000 - d;

  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "hide" } });
  assert.equal(state.mode, "hidden");
  // Hide at the open-bar bottom clamps the scroll to the compact-bar bottom
  // (d = growth): a layout-induced movement arrives as a position sync.
  state = phoneBarReduce({
    state,
    event: { kind: "scroll-position", scrollTop: scrollTopAt(growth) },
  });
  assert.equal(state.mode, "hidden");
  // Still at the end (progress 1): stays hidden on deliberate scrolls too.
  state = phoneBarReduce({
    state,
    event: {
      kind: "scroll",
      scrollTop: scrollTopAt(growth + 40),
      scrollProgress: geo.progressAt(growth + 40),
    },
  });
  assert.equal(state.mode, "hidden");
  // Leaves the end (progress returns to 0): re-arms to follow.
  const awayD = growth + inset + ramp + 40;
  state = phoneBarReduce({
    state,
    event: { kind: "scroll", scrollTop: scrollTopAt(awayD), scrollProgress: geo.progressAt(awayD) },
  });
  assert.equal(geo.progressAt(awayD), 0);
  assert.equal(state.mode, "follow");
  // Returns to the end: follow raises the bar again.
  assert.equal(geo.progressAt(0), 1);

  // Hide again, then reopen with a strip tap at the compact-bar bottom.
  state = phoneBarReduce({ state, event: { kind: "hide" } });
  state = phoneBarReduce({
    state,
    event: { kind: "scroll-position", scrollTop: scrollTopAt(growth) },
  });
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: scrollTopAt(growth) } });
  assert.equal(state.mode, "pinned");
  assert.equal(
    phoneBarTargetP({ state, busy: false, textareaFocused: false, scrollProgress: geo.progressAt(growth) }),
    1,
  );
  // Deliberate 40px steps: release after 80px hands off to follow immediately
  // — p tracks the actual end position from the release point (no hang, no
  // deferred snap). The end is only `inset` px above the compact top here, so
  // the geometrically consistent follow value applies at once.
  state = phoneBarReduce({
    state,
    event: {
      kind: "scroll",
      scrollTop: scrollTopAt(growth + 40),
      scrollProgress: geo.progressAt(growth + 40),
    },
  });
  assert.equal(state.mode, "pinned");
  state = phoneBarReduce({
    state,
    event: {
      kind: "scroll",
      scrollTop: scrollTopAt(growth + 80),
      scrollProgress: geo.progressAt(growth + 80),
    },
  });
  assert.equal(state.mode, "follow");
  const p = phoneBarTargetP({
    state,
    busy: false,
    textareaFocused: false,
    scrollProgress: geo.progressAt(growth + 80),
  });
  assert.equal(p, geo.progressAt(growth + 80));
});

test("phone bar state machine: downward scroll resets up-run accumulation", () => {
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: 1000 } });
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 960, scrollProgress: 1 } });
  assert.equal(state.upRunPx, 40);
  state = phoneBarReduce({ state, event: { kind: "scroll", scrollTop: 1000, scrollProgress: 1 } });
  assert.equal(state.upRunPx, 0);
  assert.equal(state.mode, "pinned");
});

test("phone bar state machine: send resets to follow", () => {
  let state = initialPhoneBarState();
  state = phoneBarReduce({ state, event: { kind: "strip-tap", scrollTop: 1000 } });
  assert.equal(state.mode, "pinned");
  state = phoneBarReduce({ state, event: { kind: "send" } });
  assert.equal(state.mode, "follow");
  assert.equal(state.upRunPx, 0);
});

test("scroll intent guard: programmatic upward movement is not deliberate, real input is", () => {
  // A programmatic instant scroll (direct scrollTop write, pin-to-end) is
  // marked before it moves; its scroll events are not deliberate.
  let s = initialScrollIntentState();
  s = noteProgrammaticScroll(s, 1000);
  let r = reduceScrollIntent({ state: s, nowMs: 1010 });
  assert.equal(r.deliberate, false);
  s = r.state;
  // Suppression extends while programmatic events keep flowing (smooth
  // glides stay classified for their whole duration).
  r = reduceScrollIntent({ state: s, nowMs: 1100 });
  assert.equal(r.deliberate, false);
  s = r.state;
  // Once events stop, suppression expires; an unmarked event is treated as
  // user input (scrollbar drags fire no wheel/touch/key events).
  r = reduceScrollIntent({ state: s, nowMs: 1400 });
  assert.equal(r.deliberate, true);

  // Real wheel input overrides an active smooth-scroll suppression.
  s = noteProgrammaticScroll(s, 2000, { smooth: true });
  s = noteRealScrollInput(s, 2100);
  r = reduceScrollIntent({ state: s, nowMs: 2110 });
  assert.equal(r.deliberate, true);

  // Touch session: deliberate throughout, and shortly after touchend.
  s = noteTouchScrollSession(s, true, 3000);
  r = reduceScrollIntent({ state: s, nowMs: 3500 });
  assert.equal(r.deliberate, true);
  s = noteTouchScrollSession(r.state, false, 3600);
  r = reduceScrollIntent({ state: s, nowMs: 3650 });
  assert.equal(r.deliberate, true);

  // Layout guard: clamping after a resize is not deliberate, but real input
  // during the guard window still is.
  s = noteLayoutScrollGuard(s, 5000);
  r = reduceScrollIntent({ state: s, nowMs: 5100 });
  assert.equal(r.deliberate, false);
  s = noteRealScrollInput(r.state, 5150);
  r = reduceScrollIntent({ state: s, nowMs: 5160 });
  assert.equal(r.deliberate, true);

  // The real-input window is bounded.
  s = noteRealScrollInput(s, 6000);
  r = reduceScrollIntent({ state: s, nowMs: 6000 + REAL_SCROLL_INPUT_WINDOW_MS + 1 });
  assert.equal(r.deliberate, true, "default-deliberate once no suppression is active");
});

test("scroll intent guard: a default-deliberate event does not arm the real-input window", () => {
  // An unmarked event with no suppression active is treated as user input
  // (scrollbar drags fire no wheel/touch/key events), but it must not refresh
  // the real-input window: a layout clamp misclassified this way would
  // otherwise classify the next 250ms of layout movement as player input and
  // override an active layout guard.
  let s = initialScrollIntentState();
  let r = reduceScrollIntent({ state: s, nowMs: 1000 });
  assert.equal(r.deliberate, true, "default-deliberate with no suppression active");
  assert.equal(
    r.state.lastRealInputAtMs,
    Number.NEGATIVE_INFINITY,
    "a default-deliberate event does not refresh the real-input window",
  );
  s = r.state;

  // A layout guard set after that event still classifies the next layout
  // movement as non-deliberate: the earlier default-deliberate event did not
  // arm a window that could override the guard.
  s = noteLayoutScrollGuard(s, 1010);
  r = reduceScrollIntent({ state: s, nowMs: 1020 });
  assert.equal(r.deliberate, false, "the layout guard holds; no poisoned real-input window");
  s = r.state;

  // Real input still overrides the guard.
  s = noteRealScrollInput(s, 1030);
  r = reduceScrollIntent({ state: s, nowMs: 1040 });
  assert.equal(r.deliberate, true, "real input overrides the layout guard");
  assert.equal(r.state.lastRealInputAtMs, 1040, "real input evidence refreshes the window");
});

test("send following: a layout clamp under the guard does not cancel, a deliberate upward gesture does", () => {
  // A followed send captured at the absolute story end (dock hint up, so the
  // scroller is 460px tall and scrollTop sits at the maximum:
  // scrollHeight 3698 - scrollTop 3238 - clientHeight 460 = 0).
  const followed = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 460,
    scrollTop: 3238,
  });
  assert.equal(followed.following, true);
  assert.equal(followed.revealPending, true);

  // The send hides the dock hint: the scroller grows to 540px and the browser
  // clamps scrollTop upward by 80px. The real-input window can still be active
  // from the wheel that reached the bottom, so the clamp may classify as
  // deliberate — but the viewport height changed in the same frame, which
  // marks the movement as layout, and layout never cancels.
  let follow = noteSendFollowScroll({
    state: followed,
    scrollTop: 3158,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3698,
  });
  assert.equal(follow.cancelled, false, "the layout clamp does not cancel even when classified deliberate");
  assert.equal(follow.state.following, true);
  assert.equal(follow.state.revealPending, true, "the pending reveal survives the clamp");

  // Scroll anchoring pushes the position back down when the waiting block
  // inserts (content height grows); that is layout movement too.
  follow = noteSendFollowScroll({
    state: follow.state,
    scrollTop: 3319,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3859,
  });
  assert.equal(follow.cancelled, false, "the anchoring push does not cancel either");
  assert.equal(follow.state.following, true);

  // A deliberate upward player gesture in a frame with no size change still
  // cancels: 80px past the 8px threshold.
  follow = noteSendFollowScroll({
    state: follow.state,
    scrollTop: 3239,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3859,
  });
  assert.equal(follow.cancelled, true, "a deliberate 80px upward gesture cancels the follow");
  assert.equal(follow.state.following, false);
  assert.equal(follow.state.revealPending, false);
  assert.equal(follow.state.ordinaryPending, true, "the ordinary marker survives cancellation");

  // Layout movement also never cancels when it is not deliberate (the guard
  // seam classifies it as layout), and a slow deliberate reread still
  // accumulates across frames without size changes.
  const followed2 = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 460,
    scrollTop: 3238,
  });
  let slow = noteSendFollowScroll({
    state: followed2,
    scrollTop: 3231,
    deliberate: true,
    clientHeight: 460,
    scrollHeight: 3698,
  });
  assert.equal(slow.cancelled, false, "7px stays under the threshold");
  slow = noteSendFollowScroll({
    state: slow.state,
    scrollTop: 3224,
    deliberate: true,
    clientHeight: 460,
    scrollHeight: 3698,
  });
  assert.equal(slow.cancelled, true, "the next 7px accumulates past the threshold and cancels");
});

test("send following: fresh real input cancels through consecutive size-changing frames, layout-only frames never do", () => {
  // During a followed wait the waiting status/timer can change the scroller
  // size on consecutive frames. Layout-only size changes must never cancel,
  // but a sustained real upward gesture must still cancel within a few input
  // frames: explicit fresh real-input evidence (the input count grew since
  // the previous observation) takes precedence over size-change suppression.
  let s = initialScrollIntentState();
  for (let i = 0; i < 5; i += 1) s = noteRealScrollInput(s, 1000 + i * 80);
  const followed = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 460,
    scrollTop: 3238,
    inputSeq: s.inputSeq,
  });
  assert.equal(followed.following, true);
  assert.equal(followed.scrollRun.lastInputSeq, 5, "the capture seeds the input count at send time");

  // The send hides the dock hint: the scroller grows and the browser clamps
  // scrollTop upward. No input arrived since the capture, so the count is
  // unchanged and the clamp re-syncs without cancelling, even classified
  // deliberate inside the real-input window.
  let follow = noteSendFollowScroll({
    state: followed,
    scrollTop: 3158,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3698,
    inputSeq: s.inputSeq,
  });
  assert.equal(follow.cancelled, false, "the clamp does not cancel");
  follow = noteSendFollowScroll({
    state: follow.state,
    scrollTop: 3319,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3859,
    inputSeq: s.inputSeq,
  });
  assert.equal(follow.cancelled, false, "the anchoring push does not cancel");
  assert.equal(follow.state.following, true);

  // Consecutive size-changing frames during the held wait (the waiting
  // timer/phase text changes the block height each frame) with no input:
  // layout-only, so any number of them never cancels.
  let layout = follow.state;
  for (let i = 0; i < 6; i += 1) {
    const r = noteSendFollowScroll({
      state: layout,
      scrollTop: 3319,
      deliberate: true,
      clientHeight: 540,
      scrollHeight: 3859 + (i + 1) * 7,
      inputSeq: s.inputSeq,
    });
    assert.equal(r.cancelled, false, `layout-only size-change frame ${i + 1} does not cancel`);
    layout = r.state;
  }
  assert.equal(layout.following, true, "the follow survives any number of layout-only frames");

  // A sustained real upward wheel during those size-changing frames: each
  // wheel event increments the input count, so each frame is fresh and the
  // gesture cancels on the first or within at most 3 real-input frames.
  let gesture = layout;
  let cancelledAt = -1;
  for (let i = 0; i < 3; i += 1) {
    s = noteRealScrollInput(s, 2000 + i * 80);
    const r = noteSendFollowScroll({
      state: gesture,
      scrollTop: 3319 - (i + 1) * 40,
      deliberate: true,
      clientHeight: 540,
      scrollHeight: 3859 + (7 + i) * 7,
      inputSeq: s.inputSeq,
    });
    if (r.cancelled && cancelledAt < 0) cancelledAt = i + 1;
    gesture = r.state;
  }
  assert.ok(
    cancelledAt >= 1 && cancelledAt <= 3,
    `the sustained gesture cancels within 3 real-input frames (cancelled at frame ${cancelledAt})`,
  );
  assert.equal(gesture.following, false);
  assert.equal(gesture.revealPending, false);
  assert.equal(gesture.ordinaryPending, true, "the ordinary marker survives cancellation");

  // One input event is fresh on exactly one frame: a single small wheel in a
  // size-changing frame accumulates once, and later layout-only size changes
  // must not re-trigger freshness from that same event.
  const followed2 = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 460,
    scrollTop: 3238,
    inputSeq: 5,
  });
  let single = noteSendFollowScroll({
    state: followed2,
    scrollTop: 3233,
    deliberate: true,
    clientHeight: 460,
    scrollHeight: 3705,
    inputSeq: 6,
  });
  assert.equal(single.cancelled, false, "a 5px fresh gesture stays under the threshold");
  assert.equal(single.state.scrollRun.upwardPx, 5);
  single = noteSendFollowScroll({
    state: single.state,
    scrollTop: 3153,
    deliberate: true,
    clientHeight: 460,
    scrollHeight: 3800,
    inputSeq: 6,
  });
  assert.equal(single.cancelled, false, "the consumed input event does not cancel on later layout frames");
  assert.equal(single.state.scrollRun.upwardPx, 5, "layout frames keep but do not grow the accumulation");

  // Touch input marks freshness the same way: a touch event after the capture
  // makes the next size-changing frame fresh.
  let t = initialScrollIntentState();
  t = noteTouchScrollSession(t, true, 3000);
  const followedTouch = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 0,
    storyEndBottomPx: null,
    scrollerClientHeight: 460,
    scrollTop: 3238,
    inputSeq: t.inputSeq,
  });
  t = noteTouchScrollSession(t, true, 3080);
  const touchFrame = noteSendFollowScroll({
    state: followedTouch,
    scrollTop: 3198,
    deliberate: true,
    clientHeight: 540,
    scrollHeight: 3698,
    inputSeq: t.inputSeq,
  });
  assert.equal(touchFrame.cancelled, true, "a fresh touch frame cancels through a size change");
});

// ---------------------------------------------------------------------------
// Item 5: the sign pure rules.
// ---------------------------------------------------------------------------

test("sign timer home: none when not writing, block when visible, sign when not, never both", () => {
  assert.equal(signTimerHome({ writing: false, waitingBlockVisible: false }), "none");
  assert.equal(signTimerHome({ writing: false, waitingBlockVisible: true }), "none");
  assert.equal(signTimerHome({ writing: true, waitingBlockVisible: true }), "block");
  assert.equal(signTimerHome({ writing: true, waitingBlockVisible: false }), "sign");
});

test("sign model: hidden on earlier pages, under overlays, check card, Welcome back", () => {
  const base = {
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: false,
    waitingBlockVisible: false,
    elapsedText: "0:07",
    failed: false,
    failureBlockVisible: false,
    hasArrivedUnread: false,
    readingEarlierTurns: false,
    distFromBottom: 500,
  };
  assert.equal(signModel({ ...base, isLiveView: false }), null);
  assert.equal(signModel({ ...base, overlayOpen: true }), null);
  assert.equal(signModel({ ...base, pendingCheckVisible: true }), null);
  assert.equal(signModel({ ...base, welcomeBackOpen: true }), null);
});

test("sign model: writing shows only when the waiting block is out of view", () => {
  const base = {
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: true,
    elapsedText: "0:07",
    failed: false,
    failureBlockVisible: false,
    hasArrivedUnread: false,
    readingEarlierTurns: false,
    distFromBottom: 500,
  };
  // Waiting block visible: no sign (the block carries the timer).
  assert.equal(signModel({ ...base, waitingBlockVisible: true }), null);
  // Waiting block out of view: the sign carries the timer.
  const model = signModel({ ...base, waitingBlockVisible: false });
  assert.ok(model);
  assert.equal(model.kind, "writing");
  assert.equal(model.label, "Writing the story · 0:07 ↓");
  assert.equal(model.target, "block");
  assert.equal(model.amber, true);
});

test("sign model: failure shows only when the failure block is out of view", () => {
  const base = {
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: false,
    waitingBlockVisible: false,
    elapsedText: "0:07",
    failed: true,
    hasArrivedUnread: false,
    readingEarlierTurns: false,
    distFromBottom: 500,
  };
  assert.equal(signModel({ ...base, failureBlockVisible: true }), null);
  const model = signModel({ ...base, failureBlockVisible: false });
  assert.ok(model);
  assert.equal(model.kind, "failed");
  assert.equal(model.label, "The turn was not written ↓");
  assert.equal(model.target, "block");
});

test("sign model: new turn (amber) when latest is unread", () => {
  const model = signModel({
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: false,
    waitingBlockVisible: false,
    elapsedText: "0:00",
    failed: false,
    failureBlockVisible: false,
    hasArrivedUnread: true,
    readingEarlierTurns: true,
    distFromBottom: 500,
  });
  assert.ok(model);
  assert.equal(model.kind, "new-turn");
  assert.equal(model.label, "New turn ↓");
  assert.equal(model.amber, true);
  assert.equal(model.target, "turn");
});

test("sign model: latest turn when rereading older Turns away from bottom", () => {
  const model = signModel({
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: false,
    waitingBlockVisible: false,
    elapsedText: "0:00",
    failed: false,
    failureBlockVisible: false,
    hasArrivedUnread: false,
    readingEarlierTurns: true,
    distFromBottom: 500,
  });
  assert.ok(model);
  assert.equal(model.kind, "latest");
  assert.equal(model.label, "Latest turn ↓");
  assert.equal(model.amber, false);
});

test("sign model: no sign at the bottom with nothing unread", () => {
  const model = signModel({
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    writing: false,
    waitingBlockVisible: false,
    elapsedText: "0:00",
    failed: false,
    failureBlockVisible: false,
    hasArrivedUnread: false,
    readingEarlierTurns: false,
    distFromBottom: 10,
  });
  assert.equal(model, null);
});

test("sign model: priority writing > failed > new-turn > latest", () => {
  const base = {
    isLiveView: true,
    overlayOpen: false,
    pendingCheckVisible: false,
    welcomeBackOpen: false,
    waitingBlockVisible: false,
    elapsedText: "0:07",
    failureBlockVisible: false,
    distFromBottom: 500,
  };
  // Writing beats failed.
  const writingWins = signModel({
    ...base,
    writing: true,
    failed: true,
    hasArrivedUnread: true,
    readingEarlierTurns: true,
  });
  assert.equal(writingWins?.kind, "writing");
  // Failed beats new-turn.
  const failedWins = signModel({
    ...base,
    writing: false,
    failed: true,
    hasArrivedUnread: true,
    readingEarlierTurns: true,
  });
  assert.equal(failedWins?.kind, "failed");
  // New-turn beats latest.
  const newTurnWins = signModel({
    ...base,
    writing: false,
    failed: false,
    hasArrivedUnread: true,
    readingEarlierTurns: true,
  });
  assert.equal(newTurnWins?.kind, "new-turn");
});

test("unread arrival sign eligibility: marker, or unread latest with first line out of view", () => {
  // The in-memory arrival marker alone is enough (same-mount arrival).
  assert.equal(
    unreadArrivalSignEligible({
      hasArrivalMarker: true,
      hasLatestTurn: true,
      latestTurnRead: true,
      latestFirstLineVisible: false,
    }),
    true,
  );
  // Derived from read state plus target visibility: an unread latest Turn
  // whose first line is out of view offers New turn, so the sign survives
  // leaving/reopening Tavola and an Engine restart/remount.
  assert.equal(
    unreadArrivalSignEligible({
      hasArrivalMarker: false,
      hasLatestTurn: true,
      latestTurnRead: false,
      latestFirstLineVisible: false,
    }),
    true,
  );
  // A visible target needs no sign, even when unread (player is looking at it).
  assert.equal(
    unreadArrivalSignEligible({
      hasArrivalMarker: false,
      hasLatestTurn: true,
      latestTurnRead: false,
      latestFirstLineVisible: true,
    }),
    false,
  );
  // A read latest Turn never derives New turn from read state.
  assert.equal(
    unreadArrivalSignEligible({
      hasArrivalMarker: false,
      hasLatestTurn: true,
      latestTurnRead: true,
      latestFirstLineVisible: false,
    }),
    false,
  );
  // No latest Turn at all derives nothing.
  assert.equal(
    unreadArrivalSignEligible({
      hasArrivalMarker: false,
      hasLatestTurn: false,
      latestTurnRead: true,
      latestFirstLineVisible: true,
    }),
    false,
  );
  // Mount-local exclusions, table-driven. An own just-sent Turn never shows
  // New turn from EITHER source, even with a marker present (overlay arrival);
  // a marker-cleared Turn never re-raises on scroll-back; genuine away
  // arrivals and the remount fallback still offer it.
  const derived = { hasLatestTurn: true, latestTurnRead: false, latestFirstLineVisible: false };
  const own = { ...derived, latestOwnSend: true };
  const cases = [
    ["own send, derived source", own, false],
    ["own send + marker (overlay)", { ...own, hasArrivalMarker: true }, false],
    ["own send, line visible", { ...own, latestFirstLineVisible: true }, false],
    ["own send, already read", { ...own, latestTurnRead: true }, false],
    ["marker-cleared Turn scrolls back", { ...derived, latestCleared: true }, false],
    ["genuine away arrival marker", { ...derived, hasArrivalMarker: true }, true],
    ["remount fallback, nothing cleared", derived, true],
  ];
  for (const [name, input, expected] of cases) {
    assert.equal(unreadArrivalSignEligible(input), expected, name);
  }
});

test("story sign scroll sequence: own just-sent Turn shows Latest, never New turn", () => {
  // Reported sequence, pure: framed arrival (first line visible) offers Latest
  // turn while below; centered, no sign; further scroll (first line out of view
  // above, still unread — read state lags visibility) still no New turn for an
  // own send; read, none. Unspecified signModel inputs read falsy here.
  const own = { hasArrivalMarker: false, hasLatestTurn: true, latestTurnRead: false, latestOwnSend: true };
  const kind = (hasArrivedUnread, readingEarlierTurns) =>
    signModel({ isLiveView: true, hasArrivedUnread, readingEarlierTurns, distFromBottom: 400 })?.kind ?? null;
  const framed = unreadArrivalSignEligible({ ...own, latestFirstLineVisible: true });
  assert.equal(framed, false);
  assert.equal(kind(framed, true), "latest");
  assert.equal(kind(framed, false), null);
  const past = unreadArrivalSignEligible({ ...own, latestFirstLineVisible: false });
  assert.equal(past, false, "own send never derives New turn while scrolling through");
  assert.equal(kind(past, false), null);
  const read = unreadArrivalSignEligible({ ...own, latestTurnRead: true, latestFirstLineVisible: false });
  assert.equal(read, false);
  assert.equal(kind(read, false), null);
});
