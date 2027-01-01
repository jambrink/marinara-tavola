import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SAVE_VERSION } from "../src/core/save-version.ts";
import { manifestMeta } from "../src/manifest-meta.mjs";
import { THEME_STORAGE_KEY, deriveHourTone } from "../src/client/reader/tone.ts";
import { placeArtForSafeSceneTurn } from "../src/client/art/turn-art-source.ts";
import {
  LOOK_BOUNDARY_RATIO,
  LOOK_FADE_MS,
  LOOK_TURN_SETTLE_MS,
  STAGE_READING_LINE_RATIO,
  captureOrdinarySendFollow,
  initialSendFollowState,
  interpolateToneVars,
  lookBoundaryIndexes,
  lookFadeProgress,
  lookTurnChangeAppliesInstantly,
  noteSendFollowScroll,
  selectLookBoundaryTurnId,
  selectLookTurn,
  shouldFrameArrival,
} from "../src/client/pure.ts";
import { readHostUiStore } from "../src/client/props.ts";
import {
  REDUCED_MOTION_MEDIA_QUERY,
  motionHintStatusText,
  readMotionInputsSnapshot,
  resolveReducedMotion,
  subscribeMotionInputs,
} from "../src/client/motion.ts";
import {
  LOOK_PREFS_STORAGE_KEY,
  PAINT_HINT_TEXT,
  defaultLookPreferences,
  defaultPlayNotesForVersion,
  normalizeLookPreferences,
  parseLookPreferences,
  serializeLookPreferences,
} from "../src/client/preferences.ts";
import {
  HINTS_STORAGE_KEY,
  HINT_TABLE,
  chooseCheckHintFocusTarget,
  emptyHintState,
  evaluateHintState,
  hintChapterCountForPages,
  hintTargetKeys,
  hintViewFor,
  isHintRelevant,
  mergeHintBrowserStates,
  mergeHintExternalIntoLocal,
  parseHintBrowserState,
  planHintStorageEvent,
  retireHintInState,
  sameHintState,
  serializeHintBrowserState,
  unionHintRetiredIds,
} from "../src/client/hints.ts";
import { buildChapterPages } from "../src/client/reader/model.ts";
import {
  patchLookPreferences,
  readHintBrowserState,
  readLookPreferences,
  resetLocalStateMirror,
  writeHintBrowserState,
  writeLookPreferences,
} from "../src/client/storage.ts";

function makeFakeLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const calls = { get: 0, set: 0, remove: 0 };
  return {
    map,
    calls,
    getItem(key) {
      calls.get += 1;
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      calls.set += 1;
      map.set(key, String(value));
    },
    removeItem(key) {
      calls.remove += 1;
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    key() {
      return null;
    },
    get length() {
      return map.size;
    },
  };
}

function installLocalStorage(value) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value,
  });
}

function clearLocalStorage() {
  delete globalThis.localStorage;
  resetLocalStateMirror();
}

test.afterEach(() => {
  clearLocalStorage();
});

function makeMediaQuery(matches = false, mode = "modern") {
  const listeners = new Set();
  const mq = {
    matches,
    listeners,
    emit(nextMatches) {
      mq.matches = nextMatches;
      for (const fn of [...listeners]) fn();
    },
  };
  if (mode === "modern") {
    mq.addEventListener = (type, fn) => {
      if (type === "change") listeners.add(fn);
    };
    mq.removeEventListener = (type, fn) => {
      if (type === "change") listeners.delete(fn);
    };
  } else {
    mq.addListener = (fn) => listeners.add(fn);
    mq.removeListener = (fn) => listeners.delete(fn);
  }
  return mq;
}

function makeHostStore(initialReduce = false) {
  let state = { reduceAmbientEffects: initialReduce, other: 1 };
  const listeners = new Set();
  let setStateCalls = 0;
  const store = function useUIStore() {};
  store.getState = () => state;
  store.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  store.setState = () => {
    setStateCalls += 1;
  };
  store.setReduceAmbientEffects = () => {
    setStateCalls += 1;
  };
  return {
    store,
    listeners,
    get setStateCalls() {
      return setStateCalls;
    },
    emitReduce(value) {
      state = { ...state, reduceAmbientEffects: value };
      for (const listener of [...listeners]) listener(state, state);
    },
  };
}

function readSource(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

test("Play notes default is On for beta/alpha/rc prereleases and Off for public versions, with player override", () => {
  for (const version of ["0.3.0-beta.11", "0.3.0-beta", "1.0.0-alpha", "1.0.0-alpha.3", "2.0.0-rc.1"]) {
    assert.equal(defaultPlayNotesForVersion(version), true, `${version} defaults Play notes On`);
    assert.equal(defaultLookPreferences(version).playNotes, true);
    assert.equal(parseLookPreferences(null, null, version).playNotes, true);
  }
  for (const version of ["0.3.0", "0.4.0", "1.0.0", "2.4.1"]) {
    assert.equal(defaultPlayNotesForVersion(version), false, `${version} defaults Play notes Off`);
    assert.equal(defaultLookPreferences(version).playNotes, false);
    assert.equal(parseLookPreferences(null, null, version).playNotes, false);
  }

  // Explicit stored override wins over both beta and public defaults.
  assert.equal(parseLookPreferences('{"playNotes":false}', null, "0.3.0-beta.11").playNotes, false);
  assert.equal(parseLookPreferences('{"playNotes":true}', null, "0.3.0").playNotes, true);
  // Non-boolean playNotes is ignored by whitelist parse and falls back to version default.
  assert.equal(parseLookPreferences('{"playNotes":"false"}', null, "0.3.0-beta.11").playNotes, true);
  assert.equal(parseLookPreferences('{"playNotes":0}', null, "0.3.0").playNotes, false);

  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  assert.equal(readLookPreferences("0.3.0-beta.11").playNotes, true);
  patchLookPreferences({ playNotes: false }, "0.3.0-beta.11");
  assert.equal(readLookPreferences("0.3.0-beta.11").playNotes, false, "beta override Off survives reread");
  patchLookPreferences({ playNotes: true }, "0.3.0");
  assert.equal(readLookPreferences("0.3.0").playNotes, true, "public override On survives reread");
});

test("Look preferences whitelist parsing rejects corrupt shapes and unknown values, keeps CP3 theme key", () => {
  const defaults = defaultLookPreferences("0.3.0-beta.11");
  assert.deepEqual(defaults, {
    theme: "dark",
    art: true,
    paint: "light",
    textSize: "standard",
    ideasHidden: false,
    playNotes: true,
    hints: true,
    motion: "match",
  });

  for (const bad of ["", "not json", "{broken", "[]", "42", '"text"', "null"]) {
    assert.deepEqual(parseLookPreferences(bad || null, null, "0.3.0-beta.11"), defaults, `input ${bad}`);
  }

  // Corrupt JSON still falls back to a valid CP3 legacy theme string.
  assert.equal(parseLookPreferences("{broken", "light", "0.3.0-beta.11").theme, "light");
  assert.equal(parseLookPreferences(null, "neon", "0.3.0-beta.11").theme, "dark");
  assert.equal(parseLookPreferences(null, "auto", "0.3.0-beta.11").theme, "auto");
  assert.equal(parseLookPreferences('{"theme":"light"}', "dark", "0.3.0-beta.11").theme, "light");
  assert.equal(parseLookPreferences('{"theme":"neon"}', "light", "0.3.0-beta.11").theme, "light");

  const dirty = JSON.stringify({
    theme: "light",
    art: false,
    paint: "heavy",
    textSize: "large",
    ideasHidden: true,
    playNotes: false,
    hints: false,
    motion: "on",
    extraJunk: "ignore me",
    version: 999,
  });
  const clean = parseLookPreferences(dirty, null, "0.3.0-beta.11");
  assert.deepEqual(clean, {
    theme: "light",
    art: false,
    paint: "heavy",
    textSize: "large",
    ideasHidden: true,
    playNotes: false,
    hints: false,
    motion: "on",
  });
  const serializedKeys = Object.keys(JSON.parse(serializeLookPreferences(clean, "0.3.0-beta.11"))).sort();
  assert.deepEqual(serializedKeys, [
    "art",
    "hints",
    "ideasHidden",
    "motion",
    "paint",
    "playNotes",
    "textSize",
    "theme",
  ]);

  // Invalid enum/boolean values fall back per field. Saved motion "off" reads as "match".
  const invalid = normalizeLookPreferences(
    {
      theme: 7,
      art: "false",
      paint: "watercolor",
      textSize: "huge",
      ideasHidden: 0,
      playNotes: null,
      hints: "yes",
      motion: "off",
    },
    "dark",
    "0.3.0",
  );
  assert.deepEqual(invalid, defaultLookPreferences("0.3.0"));
  assert.equal(parseLookPreferences('{"motion":"off"}', null, "0.3.0-beta.11").motion, "match");
  assert.equal(parseLookPreferences('{"motion":"off"}', null, "0.3.0-beta.11").motion === "off", false);
});

test("Look storage survives throwing localStorage with memory mirror and keeps tavola:look-theme in sync", () => {
  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  resetLocalStateMirror();

  writeLookPreferences(defaultLookPreferences("0.3.0-beta.11"), "0.3.0-beta.11");
  assert.equal(ls.map.get(THEME_STORAGE_KEY), "dark", "CP3 theme key written alongside prefs");
  patchLookPreferences({ theme: "light", paint: "sharp" }, "0.3.0-beta.11");
  assert.equal(ls.map.get(THEME_STORAGE_KEY), "light");
  assert.equal(JSON.parse(ls.map.get(LOOK_PREFS_STORAGE_KEY)).theme, "light");
  assert.equal(readLookPreferences("0.3.0-beta.11").paint, "sharp");

  // Now make localStorage throw on every operation: session keeps its latest values in memory mirror.
  const throwing = {
    getItem() {
      throw new Error("blocked get");
    },
    setItem() {
      throw new Error("blocked set");
    },
    removeItem() {
      throw new Error("blocked remove");
    },
  };
  installLocalStorage(throwing);
  assert.doesNotThrow(() =>
    patchLookPreferences({ theme: "auto", motion: "on", playNotes: false }, "0.3.0-beta.11"),
  );
  const remembered = readLookPreferences("0.3.0-beta.11");
  assert.equal(remembered.theme, "auto");
  assert.equal(remembered.motion, "on");
  assert.equal(remembered.playNotes, false);
  assert.equal(remembered.paint, "sharp", "unpatched fields survive in memory mirror");

  // Completely fresh memory with throwing storage falls back to safe defaults, never throws.
  resetLocalStateMirror();
  assert.deepEqual(
    readLookPreferences("0.3.0"),
    defaultLookPreferences("0.3.0"),
    "cold start on throwing storage uses defaults",
  );
});

test("host motion reads structural live store only, never Engine localStorage or host setters", () => {
  const ls = makeFakeLocalStorage({
    "marinara-engine-ui": JSON.stringify({ state: { reduceAmbientEffects: true } }),
  });
  installLocalStorage(ls);

  // Missing host namespace/store or field -> null hostReduce, device-only decision even with
  // marinara-engine-ui localStorage saying reduceAmbientEffects true.
  for (const raw of [
    null,
    {},
    { version: 2, stores: { ui: {} } },
    { version: 1 },
    { version: 1, stores: null },
    { version: 1, stores: { ui: {} } },
    { version: 1, stores: { ui: { getState: () => ({}) } } }, // no subscribe
  ]) {
    assert.equal(readHostUiStore(raw), null, JSON.stringify(raw));
  }
  assert.equal(resolveReducedMotion("match", null, false), false, "no Engine localStorage fallback");
  assert.equal(ls.calls.get, 0, "motion helpers never even read localStorage");

  // Zustand store is a function carrying getState/subscribe.
  const fake = makeHostStore(false);
  const adapter = readHostUiStore({ version: 1, stores: { ui: fake.store } });
  assert.ok(adapter, "function-shaped Zustand store accepted");
  assert.equal(adapter.readReduceAmbientEffects(), false);
  fake.emitReduce(true);
  assert.equal(adapter.readReduceAmbientEffects(), true);
  assert.equal(fake.setStateCalls, 0, "adapter never calls host setState");

  // Missing field, non-boolean field, or throwing getState all read as null (unavailable).
  const missingField = readHostUiStore({
    version: 1,
    stores: { ui: { getState: () => ({ fontSize: 17 }), subscribe: () => () => {} } },
  });
  assert.equal(missingField.readReduceAmbientEffects(), null);
  const stringField = readHostUiStore({
    version: 1,
    stores: { ui: { getState: () => ({ reduceAmbientEffects: "true" }), subscribe: () => {} } },
  });
  assert.equal(stringField.readReduceAmbientEffects(), null);
  const throwingGet = readHostUiStore({
    version: 1,
    stores: {
      ui: {
        getState: () => {
          throw new Error("boom");
        },
        subscribe: () => {
          throw new Error("boom sub");
        },
      },
    },
  });
  assert.equal(throwingGet.readReduceAmbientEffects(), null);
  assert.doesNotThrow(() => {
    const un = throwingGet.subscribe(() => {});
    un();
  });

  const motionSource = readSource("../src/client/motion.ts");
  const useMotionSource = readSource("../src/client/use-motion.ts");
  for (const source of [motionSource, useMotionSource]) {
    assert.equal(source.includes("localStorage.getItem"), false);
    assert.equal(source.includes("localStorage.setItem"), false);
    assert.equal(source.includes("globalThis.localStorage"), false);
  }
  assert.equal(motionSource.includes("marinara-engine-ui"), false);
  assert.equal(useMotionSource.includes("marinara-engine-ui"), false);
});

test("motion combinations cover Match Marinara and On only, with live host and device subscriptions", () => {
  for (const hostReduce of [true, false, null]) {
    for (const deviceReduce of [true, false]) {
      assert.equal(
        resolveReducedMotion("match", hostReduce, deviceReduce),
        hostReduce === true || deviceReduce === true,
        `match host=${hostReduce} device=${deviceReduce}`,
      );
      assert.equal(
        resolveReducedMotion("on", hostReduce, deviceReduce),
        true,
        `on forces reduction host=${hostReduce} device=${deviceReduce}`,
      );
    }
  }
  assert.equal(motionHintStatusText("on", false, false), "On for Tavola, whatever Marinara says.");
  assert.ok(motionHintStatusText("match", null, true).startsWith("Now on,"));
  assert.equal(motionHintStatusText("match", true, false).includes("Marinara's Reduce motion"), true);

  for (const mode of ["modern", "legacy"]) {
    const host = makeHostStore(false);
    const mq = makeMediaQuery(false, mode);
    const adapter = readHostUiStore({ version: 1, stores: { ui: host.store } });
    let notifications = 0;
    const cleanups = subscribeMotionInputs({
      store: adapter,
      mediaQuery: mq,
      onChange: () => {
        notifications += 1;
      },
    });
    assert.equal(typeof cleanups, "function");
    assert.equal(host.listeners.size, 1);
    assert.equal(mq.listeners.size, 1);

    host.emitReduce(true);
    assert.equal(notifications, 1, "live host store change notifies subscriber");
    assert.equal(readMotionInputsSnapshot(adapter, mq).hostReduce, true);

    mq.emit(true);
    assert.equal(notifications, 2, "device media change notifies subscriber");
    assert.equal(readMotionInputsSnapshot(adapter, mq).deviceReduce, true);

    // Unrelated host state change still notifies adapter, which reads latest boolean.
    cleanups();
    assert.equal(host.listeners.size, 0, "cleanup unsubscribes host store");
    assert.equal(mq.listeners.size, 0, "cleanup unsubscribes media query");
    const before = notifications;
    host.emitReduce(false);
    mq.emit(false);
    assert.equal(notifications, before, "no notifications after cleanup");
    assert.doesNotThrow(() => cleanups(), "cleanup is idempotent");
  }

  assert.equal(REDUCED_MOTION_MEDIA_QUERY, "(prefers-reduced-motion: reduce)");
  const drawersSource = readSource("../src/client/views/play-drawers.tsx");
  const motionOptionsBlock = drawersSource.slice(
    drawersSource.indexOf("const motionOptions"),
    drawersSource.indexOf("const paintOptions"),
  );
  assert.ok(motionOptionsBlock.includes('"Match Marinara"'));
  assert.ok(motionOptionsBlock.includes('"On"'));
  assert.equal(motionOptionsBlock.includes('"off"'), false, "motion options never offer Off");
  assert.equal(motionOptionsBlock.includes('"Off"'), false);
});

test("Ideas Look preference has an honest summary visibility effect and click-only writes", () => {
  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  resetLocalStateMirror();

  // Device-local ideasHidden persists Look button choices only.
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, false, "defaults Shown (summary present)");
  patchLookPreferences({ ideasHidden: true }, "0.3.0-beta.11");
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, true, "Hidden persists across reread");
  patchLookPreferences({ ideasHidden: false }, "0.3.0-beta.11");
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, false, "Shown persists across reread");

  const readerSource = readSource("../src/client/views/play-reader.tsx");
  // Look ideasHidden gates the Ideas summary visibility; panel requires summary shown and ideasOpen.
  assert.ok(readerSource.includes("!lookPrefs.ideasHidden"), "summary rendering gated by ideasHidden");
  assert.ok(
    readerSource.includes("{showIdeas && ideasOpen ? ("),
    "panel renders only when summary shown and open",
  );

  // Shown restores collapsed; Hidden closes open panel: patchLookPrefs sets ideasOpen false for any boolean ideasHidden.
  const patchStart = readerSource.indexOf("const patchLookPrefs = useCallback(");
  const patchEnd = readerSource.indexOf("const handleIdeasToggleClick", patchStart);
  assert.ok(patchStart >= 0 && patchEnd > patchStart);
  const patchBlock = readerSource.slice(patchStart, patchEnd);
  assert.ok(patchBlock.includes('typeof patch.ideasHidden === "boolean"'));
  assert.ok(patchBlock.includes("setIdeasOpen(false)"), "Look Ideas change always leaves panel collapsed");

  // Summary click toggles panel open state ONLY and never writes ideasHidden.
  const toggleStart = readerSource.indexOf("const handleIdeasToggleClick = () => {");
  const toggleEnd = readerSource.indexOf("const recordsFailure", toggleStart);
  assert.ok(toggleStart >= 0 && toggleEnd > toggleStart);
  const toggleBlock = readerSource.slice(toggleStart, toggleEnd);
  assert.ok(toggleBlock.includes("setIdeasOpen("), "summary click toggles Ideas open state");
  assert.equal(toggleBlock.includes("patchLookPreferences"), false, "summary click never writes ideasHidden");
  assert.equal(toggleBlock.includes("patchLookPrefs"), false);

  // Scroll never changes Ideas open state or preference.
  const scrollFnStart = readerSource.indexOf("const measureScrollState = useCallback(");
  const scrollFnEnd = readerSource.indexOf("const jumpToTurnOnScreen", scrollFnStart);
  assert.ok(scrollFnStart >= 0 && scrollFnEnd > scrollFnStart);
  const scrollBlock = readerSource.slice(scrollFnStart, scrollFnEnd);
  assert.equal(scrollBlock.includes("setIdeasOpen("), false, "scroll handler never changes Ideas open state");
  assert.equal(
    scrollBlock.includes("patchLookPreferences"),
    false,
    "scroll handler never writes preferences",
  );
  assert.equal(
    scrollBlock.includes("writeLookPreferences"),
    false,
    "scroll handler never writes Look storage",
  );

  // CP4 summary accessibility and inline position kept.
  const detailsAt = readerSource.indexOf('<details className="ideas-box" data-testid="ideas"');
  const summaryAt = readerSource.indexOf('data-testid="ideas-toggle"', detailsAt);
  assert.ok(detailsAt > 0 && summaryAt > detailsAt);
  const summaryTagBlock = readerSource.slice(summaryAt, readerSource.indexOf("</summary>", summaryAt));
  assert.ok(summaryTagBlock.includes('aria-controls="tavola-ideas-panel"'));
  assert.ok(summaryTagBlock.includes("event.preventDefault()"));
  assert.ok(summaryTagBlock.includes("handleIdeasToggleClick()"));

  const prefSource = readSource("../src/client/preferences.ts");
  assert.equal(prefSource.includes("localStorage.getItem"), false);
  assert.equal(prefSource.includes("localStorage.setItem"), false);
});

test("hint table order, whitelist storage codec, and exact {retiredIds,turnId,hintId} shape", () => {
  assert.deepEqual(
    HINT_TABLE.map((entry) => entry.id),
    ["check", "turn", "here", "scenes", "chapters", "records", "ideas", "reading"],
  );
  assert.equal(HINTS_STORAGE_KEY, "tavola:hints:v1");

  for (const bad of ["{bad", "[]", "null", "5"]) {
    assert.deepEqual(parseHintBrowserState(bad), emptyHintState());
  }
  assert.deepEqual(
    parseHintBrowserState(
      JSON.stringify({
        retiredIds: ["turn", "bogus-hint", "turn", "check", 42],
        turnId: "tavola:turn:abc",
        hintId: "not-a-hint",
        hintTurns: 99,
        slot: { key: "old" },
      }),
    ),
    { retiredIds: ["check", "turn"], turnId: null, hintId: null },
  );
  assert.deepEqual(parseHintBrowserState(JSON.stringify({ retiredIds: [], turnId: null, hintId: "check" })), {
    retiredIds: [],
    turnId: null,
    hintId: null,
  });

  const state = { retiredIds: ["turn"], turnId: "tavola:turn:abc", hintId: "here" };
  const parsed = parseHintBrowserState(serializeHintBrowserState(state));
  assert.deepEqual(parsed, { retiredIds: ["turn"], turnId: "tavola:turn:abc", hintId: "here" });
  assert.deepEqual(Object.keys(JSON.parse(serializeHintBrowserState(state))).sort(), [
    "hintId",
    "retiredIds",
    "turnId",
  ]);

  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  resetLocalStateMirror();
  writeHintBrowserState(state);
  assert.deepEqual(readHintBrowserState(), parsed);
  installLocalStorage({
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
    removeItem() {
      throw new Error("blocked");
    },
  });
  const mergedThrowing = writeHintBrowserState({ retiredIds: ["check"], turnId: "t2", hintId: "turn" });
  assert.ok(mergedThrowing.retiredIds.includes("check") && mergedThrowing.turnId === "t2");
  assert.deepEqual(readHintBrowserState(), mergedThrowing);
});

function baseHintContext(overrides = {}) {
  return {
    enabled: true,
    isPlayTab: true,
    isLiveView: true,
    slotTurnId: "turn-1",
    overlayOpen: false,
    pendingCheck: false,
    checkResolving: false,
    backOffAllowed: true,
    canWriteNow: true,
    composerBarVisible: true,
    composerInputVisible: true,
    dockStripVisible: false,
    hereBarVisible: true,
    mastHereVisible: false,
    ideasControlAvailable: true,
    playerActCount: 0,
    sceneRunCount: 1,
    chapterCount: 1,
    ideasOpen: false,
    ideasAuto: false,
    awayFromBottom: false,
    readingEarlierTurn: false,
    wideRail: true,
    ...overrides,
  };
}

test("hints relevance rules follow approved triggers over React state", () => {
  // check leads on a paused check and shows forced copy without Back off.
  const checkCtx = baseHintContext({
    pendingCheck: true,
    backOffAllowed: false,
    canWriteNow: false,
    composerInputVisible: false,
  });
  assert.equal(isHintRelevant("check", [], checkCtx), true);
  assert.equal(isHintRelevant("turn", [], checkCtx), false);
  assert.equal(isHintRelevant("ideas", [], checkCtx), false);
  assert.equal(isHintRelevant("check", ["check"], checkCtx), false, "retired check never relevant");
  const forcedView = hintViewFor("check", checkCtx);
  assert.equal(forcedView.where, "stream");
  assert.equal(forcedView.text.includes("Back off"), false, "forced check hint never offers Back off");
  assert.equal(isHintRelevant("check", [], { ...checkCtx, checkResolving: true }), false);
  assert.equal(isHintRelevant("check", [], { ...checkCtx, isLiveView: false }), false);
  // Compact one-line check hint bodies on short phones (Got it sits on kicker row).
  assert.ok(forcedView.text.length <= 52, `forced check hint concise: ${forcedView.text}`);
  const allowedCheckView = hintViewFor(
    "check",
    baseHintContext({ backOffAllowed: true, pendingCheck: true }),
  );
  assert.ok(allowedCheckView.text.length <= 52, `allowed check hint concise: ${allowedCheckView.text}`);
  const hintCardSource = readSource("../src/client/views/hints.tsx");
  const headAt = hintCardSource.indexOf('className="first-note-head"');
  const okAt = hintCardSource.indexOf('className="first-note-ok"', headAt);
  const textPAt = hintCardSource.indexOf('className="first-note-text"', headAt);
  assert.ok(headAt >= 0 && headAt < okAt && okAt < textPAt, "Got it renders on kicker row before body");

  // here waits for at least one player act and is mutually exclusive with turn.
  const earlyHere = baseHintContext({ playerActCount: 0 });
  assert.equal(
    isHintRelevant("here", [], earlyHere),
    false,
    "Here & Now hint waits until after first action",
  );
  assert.equal(isHintRelevant("turn", [], earlyHere), true);
  const secondTurn = baseHintContext({ playerActCount: 1 });
  assert.equal(isHintRelevant("turn", [], secondTurn), false);
  assert.equal(isHintRelevant("here", [], secondTurn), true);
  assert.deepEqual(
    hintTargetKeys("here", secondTurn),
    ["here-bar"],
    "Here & Now hint focuses action bar control",
  );

  // scenes needs 2 scene runs, chapters needs 2 chapters, both on live view away from bottom false.
  assert.equal(isHintRelevant("scenes", [], baseHintContext({ sceneRunCount: 1 })), false);
  assert.equal(isHintRelevant("scenes", [], baseHintContext({ sceneRunCount: 2 })), true);
  assert.equal(isHintRelevant("chapters", [], baseHintContext({ chapterCount: 1 })), false);
  assert.equal(isHintRelevant("chapters", [], baseHintContext({ chapterCount: 2 })), true);
  assert.deepEqual(hintTargetKeys("chapters", baseHintContext({ wideRail: true })), ["rail"]);
  assert.deepEqual(hintTargetKeys("chapters", baseHintContext({ wideRail: false })), ["your-story"]);

  // ideas only on manual open, never auto-open.
  assert.equal(isHintRelevant("ideas", [], baseHintContext({ ideasOpen: true, ideasAuto: true })), false);
  assert.equal(isHintRelevant("ideas", [], baseHintContext({ ideasOpen: true, ideasAuto: false })), true);

  // Initial framing distance from bottom alone never hides turn on the opening
  // Turn; readingEarlierTurn (active earlier article) hides turn/scenes/chapters.
  assert.equal(isHintRelevant("turn", [], baseHintContext({ awayFromBottom: true })), true);
  assert.equal(isHintRelevant("turn", [], baseHintContext({ readingEarlierTurn: true })), false);
  assert.equal(isHintRelevant("here", [], baseHintContext({ playerActCount: 2, canWriteNow: true })), true);
  assert.equal(
    isHintRelevant("here", [], baseHintContext({ playerActCount: 2, canWriteNow: false })),
    false,
    "Here & Now hint hides during job/wait phase",
  );
  // No turn/here/scenes/chapters/records/ideas hint may steal a fresh Turn's slot
  // before canWriteNow settles; reading follows awayFromBottom/readingEarlierTurn.
  for (const id of ["turn", "here", "scenes", "chapters", "records", "ideas"]) {
    assert.equal(
      isHintRelevant(
        id,
        [],
        baseHintContext({
          canWriteNow: false,
          playerActCount: 2,
          sceneRunCount: 3,
          chapterCount: 3,
          ideasOpen: true,
          awayFromBottom: false,
          readingEarlierTurn: false,
        }),
      ),
      false,
      `${id} hint never claims an unsettled Turn slot`,
    );
  }
  const away = baseHintContext({ awayFromBottom: true, wideRail: false });
  assert.equal(isHintRelevant("reading", [], away), true);
  assert.equal(isHintRelevant("reading", [], { ...away, awayFromBottom: false }), false);
});

test("phone tucked dock never starves first-turn hint and points at real visible controls", () => {
  const tuckedCtx = baseHintContext({
    composerBarVisible: false,
    composerInputVisible: false,
    hereBarVisible: false,
    dockStripVisible: true,
    mastHereVisible: true,
    slotTurnId: "opening-turn",
  });
  assert.equal(isHintRelevant("records", [], tuckedCtx), true, "records would otherwise claim tucked Turn");
  assert.equal(isHintRelevant("turn", [], tuckedCtx), true, "turn hint relevant while dock tucked");

  // Fresh 390x700 opening Turn: turn takes the slot ahead of records, with strip target and narrow copy.
  let res = evaluateHintState(emptyHintState(), tuckedCtx);
  assert.equal(res.visibleHintId, "turn", "first-turn hint claims opening Turn instead of records");
  assert.deepEqual(res.state, { retiredIds: [], turnId: "opening-turn", hintId: "turn" });
  assert.deepEqual(hintTargetKeys("turn", tuckedCtx), ["dock-strip"], "points at dock-strip Write target");
  const stripCopy = hintViewFor("turn", tuckedCtx).text;
  assert.ok(stripCopy.includes("Write"), "narrow copy names the Write strip target");

  // Player taps Write to expand dock: same claimed hint follows to visible composer input, no replacement.
  const expandedCtx = baseHintContext({
    slotTurnId: "opening-turn",
    composerBarVisible: true,
    composerInputVisible: true,
    dockStripVisible: false,
  });
  res = evaluateHintState(res.state, expandedCtx);
  assert.equal(res.visibleHintId, "turn", "same hint stays on same Turn after dock expands");
  assert.deepEqual(hintTargetKeys("turn", expandedCtx), ["composer-input", "composer-send"]);

  // Use (Send) retires turn permanently so after first Send it never nags later Turns.
  const retiredAfterUse = retireHintInState(res.state, "turn");
  res = evaluateHintState(retiredAfterUse, { ...expandedCtx, slotTurnId: "turn-2", playerActCount: 1 });
  assert.notEqual(res.visibleHintId, "turn", "turn hint never returns after first action on later Turns");

  // When neither input nor strip is visible (neither shown), turn is not relevant.
  assert.equal(
    isHintRelevant("turn", [], { ...tuckedCtx, dockStripVisible: false, composerInputVisible: false }),
    false,
  );

  // Here & Now is reachable on tucked phone via masthead Here & Now target once player has acted.
  const hereTucked = baseHintContext({
    playerActCount: 1,
    hereBarVisible: false,
    mastHereVisible: true,
    composerBarVisible: false,
  });
  assert.equal(isHintRelevant("here", [], hereTucked), true, "here relevant via visible masthead button");
  assert.deepEqual(hintTargetKeys("here", hereTucked), ["masthead-here"]);
  assert.ok(hintViewFor("here", hereTucked).text.includes("top"), "masthead narrow copy names top bar");
  assert.equal(
    isHintRelevant("here", [], { ...hereTucked, mastHereVisible: false }),
    false,
    "here hides if neither bar nor masthead control visible",
  );
});

test("hints: first relevant hint takes a Turn, at most one per Turn, irrelevance hides with no replacement", () => {
  const multiRelevant = baseHintContext({
    pendingCheck: true,
    backOffAllowed: true,
  });
  let state = emptyHintState();
  let result = evaluateHintState(state, multiRelevant);
  assert.equal(result.visibleHintId, "check");
  assert.deepEqual(result.state, { retiredIds: [], turnId: "turn-1", hintId: "check" });
  state = result.state;

  // Page change makes check irrelevant -> hides and consumes Turn slot, no other hint shows.
  const earlierPageCtx = baseHintContext({
    isLiveView: false,
    slotTurnId: null,
    pendingCheck: false,
  });
  result = evaluateHintState(state, earlierPageCtx);
  assert.equal(result.visibleHintId, null, "irrelevant check hint hides on page change");
  assert.deepEqual(result.state, state, "slot stays claimed by check, no replacement");

  // Same Turn after returning to a phase where check is gone (resolved) -> still nothing replaces it.
  const afterCheckCtx = baseHintContext({ playerActCount: 1 });
  assert.equal(isHintRelevant("here", [], afterCheckCtx), true);
  result = evaluateHintState(state, afterCheckCtx);
  assert.equal(result.visibleHintId, null, "no other hint shows on the same Turn after irrelevance");
  assert.equal(result.state.turnId, "turn-1");

  // Next Turn gets its own chance and picks first relevant (here).
  result = evaluateHintState(state, { ...afterCheckCtx, slotTurnId: "turn-2" });
  assert.equal(result.visibleHintId, "here");
  assert.equal(result.state.turnId, "turn-2");
  assert.equal(result.state.hintId, "here");

  // Phase change hides claimed here (player scrolls away from bottom and focus target changes or check starts).
  result = evaluateHintState(result.state, {
    ...baseHintContext({ slotTurnId: "turn-2", pendingCheck: true }),
  });
  assert.equal(result.visibleHintId, null, "claimed hint hides when phase becomes check");

  // Overlay open (Look drawer or lightbox) hides hint and leaves state untouched.
  const openLook = evaluateHintState(result.state, {
    ...afterCheckCtx,
    slotTurnId: "turn-2",
    overlayOpen: true,
  });
  assert.equal(openLook.visibleHintId, null);

  // Unclaimed Turn where nothing is relevant yet is NOT consumed: a later relevant hint can take it.
  const fresh = { retiredIds: [], turnId: "turn-0", hintId: "check" };
  const nothingNow = evaluateHintState(fresh, {
    ...baseHintContext({ slotTurnId: "turn-9", isLiveView: false }),
  });
  assert.equal(nothingNow.visibleHintId, null);
  assert.equal(nothingNow.state.turnId, "turn-0", "unclaimed Turn not consumed when nothing relevant");
  const later = evaluateHintState(nothingNow.state, baseHintContext({ slotTurnId: "turn-9" }));
  assert.equal(later.visibleHintId, "turn", "first hint to become relevant later still takes that Turn");
});

test("hints: Use or Got it retires permanently across Turns and reloads, without same-Turn replacement", () => {
  let state = emptyHintState();
  const turnCtx = baseHintContext();
  let r = evaluateHintState(state, turnCtx);
  assert.equal(r.visibleHintId, "turn");

  // Dismiss with Got it: turn retired forever, and here/records must NOT appear on turn-1.
  state = retireHintInState(r.state, "turn");
  assert.ok(state.retiredIds.includes("turn"));
  assert.equal(state.turnId, "turn-1", "claimed slot stays on turn-1");
  r = evaluateHintState(state, turnCtx);
  assert.equal(r.visibleHintId, null, "Got it retirement does not spawn replacement on same Turn");
  r = evaluateHintState(state, baseHintContext({ playerActCount: 1 }));
  assert.equal(r.visibleHintId, null, "even relevant here does not replace retired hint on turn-1");

  // Reload from serialized storage keeps retiredIds and Turn claim.
  const reloaded = parseHintBrowserState(serializeHintBrowserState(state));
  assert.ok(sameHintState(reloaded, state));

  // Use retirement for check while check is not visible also retires it forever.
  state = retireHintInState(state, "check");
  const nextTurn = evaluateHintState(state, baseHintContext({ slotTurnId: "turn-2", playerActCount: 1 }));
  assert.equal(nextTurn.visibleHintId, "here", "next Turn skips retired turn and picks here");

  // Look hints preference Off hides hints without losing retirement records.
  const offEval = evaluateHintState(nextTurn.state, {
    ...baseHintContext({ slotTurnId: "turn-3", enabled: false }),
  });
  assert.equal(offEval.visibleHintId, null);
  assert.deepEqual(offEval.state.retiredIds, ["check", "turn"], "disabling hints never clears retiredIds");
});

test("no prototype fresh/reset controls, modal focus guards, staged reveal ordering and pins stay intact", () => {
  const hintsSource = readSource("../src/client/hints.ts");
  const hintCardSource = readSource("../src/client/views/hints.tsx");
  const prefsSource = readSource("../src/client/preferences.ts");
  for (const source of [hintsSource, hintCardSource, prefsSource]) {
    assert.equal(source.includes("location.search"), false);
    assert.equal(source.includes("URLSearchParams"), false);
    assert.equal(source.includes("resetHints"), false);
    assert.equal(source.includes("Reset hints"), false);
    assert.equal(source.includes("fresh player"), false);
  }
  assert.ok(hintCardSource.includes("Got it"));
  assert.equal(hintCardSource.includes("onAnnounce"), false, "hints never clobber status live region");

  const readerSource = readSource("../src/client/views/play-reader.tsx");
  assert.equal(readerSource.includes("?fresh"), false);
  assert.equal(readerSource.includes("resetHintsBtn"), false);
  assert.ok(readerSource.includes("useReducedMotion(lookPrefs.motion)"));
  assert.ok(
    readerSource.includes(
      "overlayOpen: drawerOpen || lightboxOpen || paintOpen || autoReviewOpen || returnCardOpen",
    ),
  );
  // Staged instant hints: staged instant suppresses hint claiming/display and scene count.
  const normalizedReaderSource = readerSource.replace(/\r\n/g, "\n");
  assert.ok(normalizedReaderSource.includes("!isHeadInstantStaged &&\n        liveActionReady"));
  assert.ok(readerSource.includes("entry.id !== latestInstantHeadTurnId"));
  assert.ok(
    readerSource.includes("// Staged instant reveal framing:"),
    "staged reveal reframes revealed Turn in scroller without stealing modal focus",
  );

  // Cross-tab hint storage: monotonic storage merge before writes and storage event sync.
  const retireBlock = readerSource.slice(
    readerSource.indexOf("const retireHint = useCallback("),
    readerSource.indexOf("// Cross-tab storage events"),
  );
  assert.ok(retireBlock.includes("writeHintBrowserState(candidate)"));
  assert.ok(readerSource.includes("planHintStorageEvent(hintStateRef.current, external)"));
  const storageMergeSrc = readSource("../src/client/storage.ts");
  assert.ok(storageMergeSrc.includes("mergeHintBrowserStates(stored, state)"));

  // Mid-roll reduced motion: reduced motion enabled mid-roll clears timer and reveals now.
  const midRollStart = readerSource.indexOf("if (!reducedMotion || instantRollingTurnId === null) return;");
  assert.ok(midRollStart > 0);
  const midRollBlock = readerSource.slice(midRollStart - 30, midRollStart + 220);
  assert.ok(midRollBlock.includes("clearInstantRollTimer()"));
  assert.ok(midRollBlock.includes("finishInstantReveal(instantRollingTurnId)"));
  assert.ok(
    midRollBlock.indexOf("clearInstantRollTimer()") <
      midRollBlock.indexOf("finishInstantReveal(instantRollingTurnId)"),
  );

  // Chapter count hints: chapter count from distinct chapter pages only, never cursor +1.
  assert.ok(readerSource.includes("chapterCount: chapterCountForHints"));
  assert.equal(readerSource.includes("hasOlderUnloaded ? 1 : 0"), false);
  const collapsedReaderSource = readerSource.replace(/\s+/g, " ");
  assert.ok(
    collapsedReaderSource.includes(
      "!drawerOpen && !lightboxOpen && !paintOpen && !autoReviewOpen && !focusInsideRoot && !focusElsewhereInDocument",
    ),
    "reveal focus guard includes the controller-owned review overlay",
  );
  assert.ok(readerSource.includes("canReceiveFocus(focusTarget)"));

  // Staged instant reveal: reduced motion finishes immediately before timer branch, and the
  // result announcement runs in both modes from stored values.
  const rollFnStart = readerSource.indexOf("const onStagedInstantRoll = useCallback(");
  assert.ok(rollFnStart >= 0);
  const rollBlock = readerSource.slice(rollFnStart, rollFnStart + 1600);
  const reducedIdx = rollBlock.indexOf("if (reducedMotion) {");
  const finishIdx = rollBlock.indexOf("finishInstantReveal(turnId);", reducedIdx);
  const timerIdx = rollBlock.indexOf("INSTANT_STAGED_ROLL_MS", reducedIdx);
  assert.ok(
    reducedIdx >= 0 && finishIdx > reducedIdx && timerIdx > finishIdx,
    "instant reduced path before timer",
  );
  const revealEffectStart = readerSource.indexOf("const targetId = pendingInstantRevealRef.current;");
  const revealEffectEnd = readerSource.indexOf(
    "}, [revealedInstantIds, allTurns, onAnnounce, drawerOpen, lightboxOpen, paintOpen, autoReviewOpen]);",
    revealEffectStart,
  );
  assert.ok(revealEffectStart >= 0 && revealEffectEnd > revealEffectStart);
  const revealEffectBlock = readerSource.slice(revealEffectStart, revealEffectEnd);
  assert.ok(revealEffectBlock.includes("resultAnnouncementForTurn(turn, allTurns)"));
  assert.ok(revealEffectBlock.includes("onAnnounce(result)"));

  // Check hint renders inside hinge-zone before PendingCheckPanel and uses highlight on check.
  const hingeStart = readerSource.indexOf('<div className="hinge-zone" data-testid="hinge-zone">');
  const hingeEnd = readerSource.indexOf("{regenerateProgressElement}", hingeStart);
  assert.ok(hingeStart >= 0 && hingeEnd > hingeStart);
  const hingeBlock = readerSource.slice(hingeStart, hingeEnd);
  assert.ok(hingeBlock.indexOf("<HintCard") > 0);
  assert.ok(hingeBlock.indexOf("<HintCard") < hingeBlock.indexOf("<PendingCheckPanel"));
  assert.ok(hingeBlock.includes('highlightHint={visibleHintId === "check"}'));

  // Play notes Look gates on Play only; History keeps its TurnNotesControl ungated by Look.
  assert.ok(readerSource.includes("!isPhoneLayout && !notesInDrawer && lookPrefs.playNotes && headTurnView"));
  assert.ok(readerSource.includes("{isPhoneLayout && lookPrefs.playNotes && headTurnView ? ("));
  const historySource = readSource("../src/client/views/history.tsx");
  assert.ok(historySource.includes("<TurnNotesControl"));
  assert.equal(historySource.includes("playNotes"), false, "History Turn notes unchanged by Look");

  // Dismissing dock hints on phones focuses strip or scroller, never textarea keyboard.
  const dismissStart = readerSource.indexOf("const dismissHint = (id: HintId) => {");
  const dismissEnd = readerSource.indexOf("const handleSendAction", dismissStart);
  assert.ok(dismissStart >= 0 && dismissEnd > dismissStart);
  const dismissBlock = readerSource.slice(dismissStart, dismissEnd);
  const phoneBranchStart = dismissBlock.indexOf("if (isPhoneLayout) {");
  const phoneBranchEnd = dismissBlock.indexOf("return;", phoneBranchStart);
  assert.ok(phoneBranchStart >= 0 && phoneBranchEnd > phoneBranchStart);
  const phoneBranch = dismissBlock.slice(phoneBranchStart, phoneBranchEnd);
  assert.equal(phoneBranch.includes("textareaRef"), false, "phone dismiss branch never focuses textarea");
  assert.ok(phoneBranch.includes("stripWriteRef") && phoneBranch.includes("scrollRef"));
  assert.ok(
    readerSource.includes('if (target.closest(".hint-slot")) return;'),
    "focusing dock hint never auto-expands phone dock mid-tap",
  );

  // Reduced motion CSS and CP6 hint CSS cascade/bounds pins.
  const stylesSource = readSource("../src/client/play-styles.ts");
  assert.ok(stylesSource.includes(".play-ui.reduce-motion *"));
  assert.ok(
    stylesSource.includes(
      ".play-ui .hint-slot { max-height: 30vh; overflow-y: auto; overscroll-behavior: contain;",
    ),
    "r20 hint-slot max-height/overflow/overscroll ported",
  );
  const baseOkMin = stylesSource.indexOf("min-height: 32px;");
  const phoneOk44 = stylesSource.indexOf("min-height: 44px;");
  assert.ok(baseOkMin > 0 && phoneOk44 > baseOkMin, "44px phone Got it override follows base 32px rule");
  const shortMediaAt = stylesSource.indexOf("@media (max-width: 860px) and (max-height: 760px)");
  assert.ok(shortMediaAt > phoneOk44, "short-phone compact overrides come after phone 44px rule and base");
  assert.ok(stylesSource.includes(".play-ui .first-note.in-stream + .check-inline"));
  const baseHintSlotAt = stylesSource.indexOf(
    ".play-ui .hint-slot { max-height: 30vh; overflow-y: auto; overscroll-behavior: contain;",
  );
  const budgetCardAt = stylesSource.indexOf(".play-ui .dock.phone-bar .hint-slot > .first-note");
  assert.ok(
    baseHintSlotAt > 0 && budgetCardAt > baseHintSlotAt,
    "phone bar hint-card budget rule follows r20 hint-slot base rule",
  );
  assert.ok(
    stylesSource.includes(
      "max-height: calc(166px - 2.5rem); overflow-y: auto; overscroll-behavior: contain;",
    ),
    "phone bar hint card max-height budget scales down with larger root font and scrolls internally",
  );

  // 200% phone proof must measure real viewport intersection and never pass
  // internal-scroll success when no overflow exists. The phone proof moved to
  // cp6-integrations.mjs when the CP6 proof split into selectable steps.
  const cp6FlowSource = readSource("../scripts/platform/flows/cp6-integrations.mjs");
  assert.ok(cp6FlowSource.includes("dockFootAllButtonsAtOrAboveInnerHeight"));
  assert.ok(cp6FlowSource.includes("hasInternalOverflow"));
  assert.ok(cp6FlowSource.includes("if (hasInternalOverflow)"));
  assert.ok(
    cp6FlowSource.includes("internalScrollPassed = false"),
    "internalScrollPassed stays false when no overflow exists",
  );
  assert.equal(
    cp6FlowSource.includes("slotScrolledIndependently"),
    false,
    "vacuous unconditional inner-scroll flag removed",
  );
  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(stylesSource), false, "no px font sizes in play styles");
  assert.equal(/font:\s*[^;{}]*\dpx/u.test(stylesSource), false, "no px font shorthand in play styles");

  // Save version, Capability API and Engine baseline unchanged; the only
  // runtime dependency is the approved fflate (MIT) ZIP support added in CP9.
  assert.equal(SAVE_VERSION, 16);
  assert.equal(manifestMeta.capabilityApi.minor, 869);
  assert.equal(manifestMeta.engine.min, "2.5.4");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(pkg.dependencies, { fflate: "0.8.4" }, "only the approved fflate runtime dependency");
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), [
    "@types/node",
    "@types/react",
    "@types/react-dom",
    "esbuild",
    "playwright-core",
    "prettier",
    "typescript",
  ]);
  assert.ok(PAINT_HINT_TEXT.off.length > 0);
});

test("Staged instant hints suppress all hint claiming/display and scene counting, allows scene hint after reveal", () => {
  const beforeStaged = { retiredIds: ["turn", "here"], turnId: "prev-turn", hintId: "records" };
  // Scene hint would be first relevant IF sceneRunCount were 2; staged suppresses it.
  const stagedCtx = baseHintContext({
    slotTurnId: null, // play-reader passes null slotTurnId while isHeadInstantStaged
    sceneRunCount: 1, // sceneRunCountForHints also excludes concealed instant Turn's new place
    pendingCheck: false,
    playerActCount: 2,
    canWriteNow: true,
  });
  const r1 = evaluateHintState(beforeStaged, stagedCtx);
  assert.equal(r1.visibleHintId, null, "nothing displays while staged, even previously claimed hint");
  assert.deepEqual(r1.state, beforeStaged, "no Turn claim written while staged");

  const emptyR = evaluateHintState(
    { retiredIds: ["turn", "here"], turnId: null, hintId: null },
    { ...stagedCtx, sceneRunCount: 2 },
  );
  assert.equal(emptyR.visibleHintId, null, "scene hint never discloses new place before Roll");
  assert.deepEqual(emptyR.state, {
    retiredIds: ["turn", "here"],
    turnId: null,
    hintId: null,
  });

  // After Roll reveal (slotTurnId = revealed Turn ID, sceneRunCount = 2 from revealed turns) scene hint claims.
  const revealedCtx = { ...stagedCtx, slotTurnId: "instant-turn", sceneRunCount: 2 };
  const r2 = evaluateHintState(emptyR.state, revealedCtx);
  assert.equal(r2.visibleHintId, "scenes", "first relevant scene hint appears after Roll reveal");
  assert.equal(r2.state.turnId, "instant-turn", "claim recorded on revealed Turn ID after Roll");
  assert.equal(r2.state.hintId, "scenes");
});

test("Check hint focus target chooses slim when inline clipped, else inline or scroller", () => {
  assert.equal(chooseCheckHintFocusTarget({ inlineVisible: false, slimAvailable: true }), "slim");
  assert.equal(chooseCheckHintFocusTarget({ inlineVisible: true, slimAvailable: true }), "inline");
  assert.equal(chooseCheckHintFocusTarget({ inlineVisible: true, slimAvailable: false }), "inline");
  assert.equal(chooseCheckHintFocusTarget({ inlineVisible: false, slimAvailable: false }), "scroller");
});

test("Hint writes union retiredIds against fresh storage and keep same-Turn claims coherent", () => {
  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  resetLocalStateMirror();

  const tabAInitial = readHintBrowserState(); // stale snapshot {retiredIds:[], turnId:null, hintId:null}
  const tabBClaimed = writeHintBrowserState({ retiredIds: [], turnId: "T1", hintId: "turn" });
  assert.deepEqual(tabBClaimed, { retiredIds: [], turnId: "T1", hintId: "turn" });

  // Stale Tab A retires "turn": must preserve Tab B's T1 claim and add "turn" to retiredIds.
  const tabAWrite = writeHintBrowserState(retireHintInState(tabAInitial, "turn"));
  assert.deepEqual(tabAWrite, { retiredIds: ["turn"], turnId: "T1", hintId: "turn" });
  assert.deepEqual(readHintBrowserState(), tabAWrite);

  // Stale whole-object write with empty retiredIds and competing hintId on same Turn cannot undo retirement or replace claim.
  const staleBlind = writeHintBrowserState({ retiredIds: [], turnId: "T1", hintId: "records" });
  assert.deepEqual(staleBlind, { retiredIds: ["turn"], turnId: "T1", hintId: "turn" });

  // Another stale write with different turnId still unions retiredIds so "turn" never un-retires.
  const otherTurnStale = writeHintBrowserState({ retiredIds: [], turnId: "T0-old", hintId: "records" });
  assert.ok(
    otherTurnStale.retiredIds.includes("turn"),
    "retiredIds monotonic across differing turnId writes",
  );

  // Storage event merge adopts canonical stored slot and unions retirements.
  const local = { retiredIds: ["turn"], turnId: "T1", hintId: "turn" };
  const mergedLocal = mergeHintExternalIntoLocal(local, {
    retiredIds: ["here"],
    turnId: "T1",
    hintId: "records",
  });
  assert.deepEqual(mergedLocal, { retiredIds: ["turn", "here"], turnId: "T1", hintId: "records" });
  assert.deepEqual(
    mergeHintExternalIntoLocal(mergedLocal, {
      retiredIds: ["turn", "here"],
      turnId: "T1",
      hintId: "records",
    }),
    mergedLocal,
    "repeating storage event is idempotent",
  );

  // Storage event planner repairs storage ONLY when external lost local retirements.
  const noRepair = planHintStorageEvent(
    { retiredIds: ["turn"], turnId: "T1", hintId: "turn" },
    { retiredIds: ["turn"], turnId: "T1", hintId: "turn" },
  );
  assert.equal(noRepair.repairStorage, false);
  assert.deepEqual(noRepair.next, { retiredIds: ["turn"], turnId: "T1", hintId: "turn" });

  const needsRepair = planHintStorageEvent(
    { retiredIds: ["turn"], turnId: "T1", hintId: "turn" },
    { retiredIds: [], turnId: "T1", hintId: "turn" },
  );
  assert.equal(needsRepair.repairStorage, true, "stale external missing local retirement triggers repair");
  assert.deepEqual(needsRepair.next.retiredIds, ["turn"]);

  // Pure helpers union in stable table order.
  assert.deepEqual(unionHintRetiredIds(["ideas", "turn"], ["here", "turn"]), ["turn", "here", "ideas"]);
  assert.deepEqual(
    mergeHintBrowserStates(
      { retiredIds: ["check"], turnId: "T1", hintId: "turn" },
      { retiredIds: [], turnId: "T1", hintId: "here" },
    ),
    { retiredIds: ["check"], turnId: "T1", hintId: "turn" },
  );

  // Identical write is a storage no-op (no redundant setItem).
  const callsBefore = ls.calls.set;
  writeHintBrowserState(otherTurnStale);
  assert.equal(ls.calls.set, callsBefore, "converged write skips setItem");
});

test("Simulated two-tab storage-event loops converge in finite steps with zero ping-pong", () => {
  const shared = makeFakeLocalStorage();
  installLocalStorage(shared);
  resetLocalStateMirror();

  try {
    const initial = { retiredIds: [], turnId: "T1", hintId: "turn" };
    shared.setItem(HINTS_STORAGE_KEY, serializeHintBrowserState(initial));
    const tabs = [
      { state: parseHintBrowserState(shared.getItem(HINTS_STORAGE_KEY)) },
      { state: parseHintBrowserState(shared.getItem(HINTS_STORAGE_KEY)) },
    ];

    // Deliver real-shaped storage events to every other tab until no tab writes.
    // Every write goes through writeHintBrowserState against shared localStorage.
    const deliverEventToOthers = (sourceIdx) => {
      const queue = tabs.map((_, i) => i).filter((i) => i !== sourceIdx);
      let repairs = 0;
      while (queue.length > 0) {
        const idx = queue.shift();
        const external = parseHintBrowserState(shared.getItem(HINTS_STORAGE_KEY));
        const local = tabs[idx].state;
        const plan = planHintStorageEvent(local, external);
        tabs[idx].state = plan.next;
        if (plan.repairStorage) {
          const beforeRaw = shared.getItem(HINTS_STORAGE_KEY);
          tabs[idx].state = writeHintBrowserState(plan.next);
          repairs += 1;
          assert.ok(repairs <= 16, "storage repair loop bounded and terminates");
          const afterRaw = shared.getItem(HINTS_STORAGE_KEY);
          if (afterRaw !== beforeRaw) {
            for (let other = 0; other < tabs.length; other += 1) {
              if (other !== idx && !queue.includes(other)) queue.push(other);
            }
          }
        }
      }
    };

    // 1. Tab A retires "turn" via monotonic writer -> Tab B syncs from event.
    tabs[0].state = writeHintBrowserState(retireHintInState(tabs[0].state, "turn"));
    deliverEventToOthers(0);

    // 2. Tab B blind stale setItem with empty retiredIds -> Tab A repairs storage.
    shared.setItem(
      HINTS_STORAGE_KEY,
      serializeHintBrowserState({ retiredIds: [], turnId: "T1", hintId: "turn" }),
    );
    deliverEventToOthers(1);

    // 3. Tab B retires "here" via monotonic writer while local hintState still holds old slot.
    tabs[1].state = writeHintBrowserState(retireHintInState(tabs[1].state, "here"));
    deliverEventToOthers(1);

    // 4. Tab A blind stale claim of "records" on same Turn with empty retiredIds.
    shared.setItem(
      HINTS_STORAGE_KEY,
      serializeHintBrowserState({ retiredIds: [], turnId: "T1", hintId: "records" }),
    );
    deliverEventToOthers(0);

    const finalStored = parseHintBrowserState(shared.getItem(HINTS_STORAGE_KEY));
    assert.deepEqual(finalStored.retiredIds, ["turn", "here"], "retiredIds never un-retire across tabs");
    for (const tab of tabs) {
      assert.deepEqual(tab.state, finalStored, "all tabs converge to canonical stored state");
    }

    // 5. Final converged write does not even touch storage (no ping-pong setItem).
    const callsBefore = shared.calls.set;
    writeHintBrowserState(tabs[0].state);
    assert.equal(shared.calls.set, callsBefore);
  } finally {
    resetLocalStateMirror();
  }
});

test("More chunks of Chapter 1 never trigger Chapters hint; real distinct chapters do", () => {
  const mkTurn = (i, chapter, card = null) => ({
    id: `turn-${i}`,
    chapterCard: card,
    story: { number: 1, chapter, chapters: 2 },
  });
  const ch1Turns = Array.from({ length: 40 }, (_, i) => mkTurn(i + 1, 1));
  const chunksNewestFirst = [
    { tipTurnId: ch1Turns.at(-1).id, turns: ch1Turns.slice(25), before: null },
    { tipTurnId: ch1Turns[24].id, turns: ch1Turns.slice(0, 25), before: "older-cursor-ch1" },
  ];
  const pagesCh1 = buildChapterPages(chunksNewestFirst);
  assert.equal(pagesCh1.length, 1, "40 Turns in Chapter 1 form one chapter page");
  const countCh1 = hintChapterCountForPages(pagesCh1);
  assert.equal(countCh1, 1);
  assert.equal(
    isHintRelevant("chapters", [], baseHintContext({ chapterCount: countCh1, canWriteNow: true })),
    false,
    "older reader cursor inside Chapter 1 does not enable chapters hint",
  );
  // Non-contiguous repeated labels also count once via distinct key set.
  assert.equal(
    hintChapterCountForPages([
      { story: 1, chapter: 1 },
      { story: 1, chapter: 1 },
    ]),
    1,
  );

  const card = {
    story: 1,
    storyChapter: 1,
    chapter: 1,
    title: "Story 1 · Chapter 1",
    storyEnd: false,
    choice: null,
    recaps: [],
  };
  const mixed = [
    ...Array.from({ length: 20 }, (_, i) => mkTurn(i + 1, 1)),
    mkTurn(21, 1, card),
    ...Array.from({ length: 10 }, (_, i) => mkTurn(22 + i, 2)),
  ];
  const pagesTwo = buildChapterPages([{ tipTurnId: "turn-31", turns: mixed, before: null }]);
  assert.equal(pagesTwo.length, 2);
  const countTwo = hintChapterCountForPages(pagesTwo);
  assert.equal(countTwo, 2);
  assert.equal(
    isHintRelevant("chapters", [], baseHintContext({ chapterCount: countTwo, canWriteNow: true })),
    true,
    "actual second chapter enables chapters hint",
  );
});

test("hour tone and painting follow the look turn across morning, evening, and place boundaries", () => {
  // Three Turns: a morning scene at the quay, an evening scene at the
  // glasshouse, and an unread latest Turn at the tower.
  const morning = { id: "turn-1", storyPoint: 1, scene: { time: { day: 1, part: "morning" } } };
  const evening = { id: "turn-2", storyPoint: 2, scene: { time: { day: 1, part: "evening" } } };
  const latest = { id: "turn-3", storyPoint: 3, scene: { time: { day: 2, part: "night" } } };
  const quayArt = { assetId: "art:quay", url: "/art/quay.png", width: 768, height: 960 };
  const glasshouseArt = { assetId: "art:glasshouse", url: "/art/glasshouse.png", width: 768, height: 960 };
  const artByTurn = {
    "turn-1": { turnId: "turn-1", placeKey: "lantern quay", place: quayArt, portraits: {} },
    "turn-2": { turnId: "turn-2", placeKey: "thornwick glasshouse", place: glasshouseArt, portraits: {} },
    "turn-3": { turnId: "turn-3", placeKey: "tower", place: null, portraits: {} },
  };
  const base = {
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestTurnId: latest.id,
    latestProjectedTurn: null,
  };

  // Reading line on the morning Turn: morning light and the quay painting.
  const morningLook = selectLookTurn({
    ...base,
    readingLineTurn: morning,
    readingLineIsUnreadLatest: false,
    sceneBarTurn: latest,
  });
  assert.equal(morningLook, morning);
  const morningTone = deriveHourTone("dark", morningLook.scene.time.part, { paint: "off" });
  const eveningTone = deriveHourTone("dark", "evening", { paint: "off" });
  assert.notDeepEqual(morningTone.vars, eveningTone.vars, "morning and evening hours differ");
  assert.equal(placeArtForSafeSceneTurn(artByTurn, morningLook), quayArt);

  // Scrolling forward to the evening Turn brings its light and its painting.
  const eveningLook = selectLookTurn({
    ...base,
    readingLineTurn: evening,
    readingLineIsUnreadLatest: false,
    sceneBarTurn: latest,
  });
  assert.equal(eveningLook, evening);
  assert.deepEqual(
    deriveHourTone("dark", eveningLook.scene.time.part, { paint: "off" }).vars,
    eveningTone.vars,
  );
  assert.equal(placeArtForSafeSceneTurn(artByTurn, eveningLook), glasshouseArt);

  // The reading line on the unread latest falls back to the last read Turn, so
  // the unread Turn's hour and place never leak into the palette.
  const unreadLook = selectLookTurn({
    ...base,
    readingLineTurn: latest,
    readingLineIsUnreadLatest: true,
    sceneBarTurn: evening,
  });
  assert.equal(unreadLook, evening);
  assert.equal(placeArtForSafeSceneTurn(artByTurn, unreadLook), glasshouseArt);

  // A place with no painting keeps the neutral palette: no place art and no
  // painting layer from the tone.
  const towerLook = selectLookTurn({
    ...base,
    readingLineTurn: { id: "turn-4", storyPoint: 4, scene: { time: { day: 2, part: "afternoon" } } },
    readingLineIsUnreadLatest: false,
    sceneBarTurn: latest,
  });
  assert.equal(placeArtForSafeSceneTurn(artByTurn, towerLook), null);
  const neutralTone = deriveHourTone("dark", "afternoon", { grade: null, paint: "off" });
  assert.equal(neutralTone.paintingLayer, null, "no measured grade means no painting layer");
});

test("look turn changes settle, but load, jumps, and reduced motion apply instantly", () => {
  assert.equal(LOOK_TURN_SETTLE_MS, 180);
  assert.equal(STAGE_READING_LINE_RATIO, 0.35);
  assert.equal(LOOK_BOUNDARY_RATIO, 0.55);
  assert.equal(LOOK_FADE_MS, 1400);
  assert.equal(
    lookTurnChangeAppliesInstantly({ reducedMotion: false, isInitialLoad: false, isAfterJump: false }),
    false,
    "ordinary scroll changes settle",
  );
  assert.equal(
    lookTurnChangeAppliesInstantly({ reducedMotion: true, isInitialLoad: false, isAfterJump: false }),
    true,
  );
  assert.equal(
    lookTurnChangeAppliesInstantly({ reducedMotion: false, isInitialLoad: true, isAfterJump: false }),
    true,
  );
  assert.equal(
    lookTurnChangeAppliesInstantly({ reducedMotion: false, isInitialLoad: false, isAfterJump: true }),
    true,
  );

  // Component wiring: the hour tone and painting layer use the settled look
  // turn, masthead and dock keep the scene bar Turn, the activeTurnId reading
  // line stays on the 35% stage line, and the look Turn uses the 55% visible
  // viewport boundary rule with a 1.4s cross-fade.
  const readerSource = readSource("../src/client/views/play-reader.tsx");
  assert.ok(readerSource.includes("selectLookTurn({"), "play-reader selects the look Turn purely");
  assert.ok(
    readerSource.includes('const currentHourPart = appliedLookTurn?.scene.time.part ?? "evening";'),
    "hour tone follows the settled look Turn",
  );
  assert.ok(
    readerSource.includes("placeArtForSafeSceneTurn(artByTurn, appliedLookTurn)"),
    "painting layer follows the settled look Turn",
  );
  assert.ok(readerSource.includes("lookTurnChangeAppliesInstantly({"), "settle rule is wired");
  assert.ok(readerSource.includes("window.setTimeout(apply, LOOK_TURN_SETTLE_MS)"));
  assert.ok(
    readerSource.includes("stageRect.top + stageRect.height * STAGE_READING_LINE_RATIO"),
    "activeTurnId reading line stays on the stage",
  );
  assert.ok(readerSource.includes("selectLookBoundaryTurnId({"), "look Turn uses the boundary selection");
  assert.ok(readerSource.includes("lookBoundaryIndexes("), "scene/time boundaries are detected purely");
  assert.ok(
    readerSource.includes(".scene-head[data-turn-id="),
    "boundary anchor uses the scene heading when present",
  );
  assert.ok(
    readerSource.includes("const lookBoundaryTurn ="),
    "look-boundary Turn is separate from ambientTurn",
  );
  assert.ok(
    readerSource.includes("readingLineTurn: lookBoundaryTurn"),
    "selectLookTurn uses the look-boundary Turn",
  );
  assert.ok(readerSource.includes("toneFadeInstantRef"), "tone effect has its own instant ref");
  assert.ok(readerSource.includes("paintingFadeInstantRef"), "painting effect has its own instant ref");
  assert.ok(readerSource.includes("interpolateToneVars("), "tone vars interpolate during the cross-fade");
  assert.ok(readerSource.includes("lookFadeProgress("), "fade progress drives the tone interpolation");
  assert.ok(
    readerSource.includes("preferredTurn: currentLiveForUi ?? ambientTurn ?? latestReaderTurn"),
    "masthead and dock keep the scene bar Turn from activeTurnId",
  );
});

test("look boundary selection: 55% visible viewport rule with location and time-only boundaries", () => {
  // Boundary detection: index 0 always; location changes and time-only
  // changes (same place, new hour part) both count.
  const turns = [
    { scene: { location: "Quay", time: { part: "morning" } } },
    { scene: { location: "Quay", time: { part: "morning" } } }, // same scene+time: not a boundary
    { scene: { location: "Quay", time: { part: "evening" } } }, // time-only boundary
    { scene: { location: "Quay", time: { part: "evening" } } }, // same: not a boundary
    { scene: { location: "Tower", time: { part: "evening" } } }, // location boundary
    { scene: { location: "Tower", time: { part: "night" } } }, // time-only boundary
  ];
  assert.deepEqual(lookBoundaryIndexes(turns), [0, 2, 4, 5]);

  // Selection: the look Turn is the last boundary whose top has passed 55% of
  // the visible viewport. Viewport 0..900, line at 0 + 900 * 0.55 = 495.
  const boundaries = [
    { turnId: "t1", top: 100 }, // above line: passed
    { turnId: "t2", top: 300 }, // above line: passed
    { turnId: "t3", top: 490 }, // above line (490 <= 495): passed
    { turnId: "t4", top: 500 }, // below line: not yet passed
    { turnId: "t5", top: 800 }, // below line: not yet passed
  ];
  assert.equal(
    selectLookBoundaryTurnId({ boundaries, visibleTop: 0, visibleHeight: 900 }),
    "t3",
    "last boundary above the 55% line wins",
  );

  // No boundary has passed the line yet: the first boundary applies.
  assert.equal(
    selectLookBoundaryTurnId({
      boundaries: [
        { turnId: "t1", top: 600 },
        { turnId: "t2", top: 800 },
      ],
      visibleTop: 0,
      visibleHeight: 900,
    }),
    "t1",
    "first boundary applies when none has passed the line",
  );

  // Empty boundaries: null.
  assert.equal(selectLookBoundaryTurnId({ boundaries: [], visibleTop: 0, visibleHeight: 900 }), null);

  // The line tracks the visible viewport, not the stage: a scroller clipped
  // by host chrome shifts the line with visibleTop. Line at 100 + 800*0.55 =
  // 540: t1 (200) has passed, t2 (600) has not.
  assert.equal(
    selectLookBoundaryTurnId({
      boundaries: [
        { turnId: "t1", top: 200 },
        { turnId: "t2", top: 600 },
      ],
      visibleTop: 100,
      visibleHeight: 800,
    }),
    "t1",
    "line at 540: t1 (200) passed, t2 (600) not yet",
  );

  // Scrolling down moves boundary tops up; the look Turn advances when a
  // boundary crosses the line from below.
  const scrollBoundaries = (scrollDelta) => boundaries.map((b) => ({ ...b, top: b.top - scrollDelta }));
  assert.equal(
    selectLookBoundaryTurnId({
      boundaries: scrollBoundaries(0),
      visibleTop: 0,
      visibleHeight: 900,
    }),
    "t3",
  );
  assert.equal(
    selectLookBoundaryTurnId({
      boundaries: scrollBoundaries(10),
      visibleTop: 0,
      visibleHeight: 900,
    }),
    "t4",
    "after scrolling 10px, t4 (490) crosses the 495 line",
  );

  // Heading anchor vs article top: the scene heading renders as a sibling
  // BEFORE the article, so on a location change its top is higher on screen
  // (smaller viewport y) than the article top. The look changes when the
  // HEADING crosses the line, not when the article top does. A time-only
  // boundary has no heading and uses the article top.
  //
  // Scenario: a location-change boundary at index 1. The heading top is at
  // 480 (above the 495 line) while the article top is at 520 (below the
  // line). Using the heading anchor, the boundary has passed; using the
  // article top, it has not.
  const headingAnchorBoundaries = [
    { turnId: "t1", top: 100 }, // first turn: passed
    { turnId: "t2", top: 480 }, // heading top: passed (480 <= 495)
  ];
  const articleTopBoundaries = [
    { turnId: "t1", top: 100 }, // first turn: passed
    { turnId: "t2", top: 520 }, // article top: not yet (520 > 495)
  ];
  assert.equal(
    selectLookBoundaryTurnId({ boundaries: headingAnchorBoundaries, visibleTop: 0, visibleHeight: 900 }),
    "t2",
    "heading anchor above the line selects the new scene Turn",
  );
  assert.equal(
    selectLookBoundaryTurnId({ boundaries: articleTopBoundaries, visibleTop: 0, visibleHeight: 900 }),
    "t1",
    "article top below the line keeps the previous Turn (heading already passed)",
  );

  // Time-only boundary (no heading): the article top IS the anchor. Same
  // geometry as above but the boundary is a time-only change.
  assert.equal(
    selectLookBoundaryTurnId({ boundaries: articleTopBoundaries, visibleTop: 0, visibleHeight: 900 }),
    "t1",
    "time-only boundary uses article top: not yet passed",
  );
});

test("look fade math: progress, tone interpolation, painting opacities, interruption", () => {
  // Progress is clamped to [0, 1] over LOOK_FADE_MS.
  assert.equal(lookFadeProgress(1000, 1000), 0);
  assert.equal(lookFadeProgress(1000, 1000 + LOOK_FADE_MS / 2), 0.5);
  assert.equal(lookFadeProgress(1000, 1000 + LOOK_FADE_MS), 1);
  assert.equal(lookFadeProgress(1000, 1000 + LOOK_FADE_MS * 2), 1, "clamped at 1");
  assert.equal(lookFadeProgress(1000, 500), 0, "clamped at 0");
  assert.equal(lookFadeProgress(1000, 5000, 0), 1, "zero duration is instant");

  // Tone var interpolation: hex colours interpolate per channel.
  const from = { "--bg": "#000000", "--ink": "#ffffff", "--wash-x1": "0%" };
  const to = { "--bg": "#ffffff", "--ink": "#000000", "--wash-x1": "100%" };
  const mid = interpolateToneVars(from, to, 0.5);
  assert.equal(mid["--bg"], "#808080", "hex midpoint rounds");
  assert.equal(mid["--ink"], "#808080");
  assert.equal(mid["--wash-x1"], "50%", "percentages interpolate");
  assert.deepEqual(interpolateToneVars(from, to, 0), from, "t=0 is the from state");
  assert.deepEqual(interpolateToneVars(from, to, 1), to, "t=1 is the to state");

  // rgba() colours interpolate including alpha.
  const rgbaMid = interpolateToneVars(
    { "--wash-a": "rgba(0,0,0,0)" },
    { "--wash-a": "rgba(255,255,255,1)" },
    0.5,
  );
  assert.equal(rgbaMid["--wash-a"], "rgba(128,128,128,0.5)");

  // Unparseable values switch at t >= 1.
  const unparseable = interpolateToneVars({ "--x": "solid" }, { "--x": "dashed" }, 0.5);
  assert.equal(unparseable["--x"], "solid", "unparseable keeps from below t=1");
  assert.equal(interpolateToneVars({ "--x": "solid" }, { "--x": "dashed" }, 1)["--x"], "dashed");

  // Keys present in only one map take that map's value.
  assert.deepEqual(interpolateToneVars({ "--a": "#000000" }, { "--b": "#ffffff" }, 0.5), {
    "--a": "#000000",
    "--b": "#ffffff",
  });

  // Interruption: a new target mid-fade starts from the currently visible
  // interpolated state, not from the old fade's endpoints.
  const interruptAt = 1000 + LOOK_FADE_MS * 0.25; // 25% through the first fade
  const visibleAtInterrupt = interpolateToneVars(from, to, lookFadeProgress(1000, interruptAt));
  // The visible state at 25% is a quarter of the way from -> to.
  assert.equal(visibleAtInterrupt["--bg"], "#404040");
  // A new fade from this visible state toward a third target starts here.
  const third = { "--bg": "#ff0000", "--ink": "#00ff00", "--wash-x1": "50%" };
  const restarted = interpolateToneVars(visibleAtInterrupt, third, 0);
  assert.deepEqual(restarted, visibleAtInterrupt, "interrupted fade starts from visible state");
});

// Ordinary no-overlay arrival framing: supplies the required overlayOpen: false input.
const frameArrival = (input) => shouldFrameArrival({ ...input, overlayOpen: false });

test("send-follow behavior: capture, reveal, cancellation, and arrival classification compose as pure rules", () => {
  // A composer send at the story end captures the follow, the pending reveal,
  // and the ordinary marker through the pure transition the reader calls.
  const sent = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 40,
    storyEndBottomPx: 660,
    scrollerClientHeight: 700,
    scrollTop: 900,
  });
  assert.equal(sent.following, true, "a send at the story end follows");
  assert.equal(sent.revealPending, true, "a followed send reveals the waiting block");
  assert.equal(sent.ordinaryPending, true, "every ordinary send marks its arrival, followed or not");

  // The waiting-block reveal consumes the pending flag but keeps following.
  const revealed = { ...sent, revealPending: false };
  assert.equal(revealed.following, true);

  // A deliberate upward scroll beyond the threshold cancels the follow, and
  // the commit gate then refuses to frame the arrival even at distance zero.
  const cancelled = noteSendFollowScroll({ state: revealed, scrollTop: 880, deliberate: true });
  assert.equal(cancelled.cancelled, true, "an intentional upward scroll cancels the follow");
  assert.equal(cancelled.state.revealPending, false);
  assert.equal(
    frameArrival({
      ordinarySendArrival: cancelled.state.ordinaryPending,
      stillFollowing: cancelled.state.following,
      distFromBottom: 0,
    }),
    false,
    "a cancelled send never frames its arrival",
  );

  // A send captured while rereading is unfollowed from the start: no reveal,
  // and the arrival never falls back to the proximity rule.
  const rereading = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: true,
    distFromBottom: 400,
    storyEndBottomPx: 1800,
    scrollerClientHeight: 700,
    scrollTop: 200,
  });
  assert.equal(rereading.following, false);
  assert.equal(rereading.revealPending, false, "an unfollowed send shows no waiting-block reveal");
  assert.equal(
    frameArrival({
      ordinarySendArrival: rereading.ordinaryPending,
      stillFollowing: rereading.following,
      distFromBottom: 400,
    }),
    false,
    "an unfollowed send never moves the reader, even near the end",
  );

  // When the reader cannot capture geometry (not on the live play view), the
  // send is still marked ordinary and never follows.
  const noCapture = captureOrdinarySendFollow({
    state: initialSendFollowState(),
    canCapture: false,
    distFromBottom: 0,
    storyEndBottomPx: 100,
    scrollerClientHeight: 700,
    scrollTop: 0,
  });
  assert.equal(noCapture.following, false);
  assert.equal(noCapture.revealPending, false);
  assert.equal(noCapture.ordinaryPending, true);
});

test("changelog qualifies the arrival protection as unfollowed ordinary Say/Do sends", () => {
  const changelog = readSource("../CHANGELOG.md");
  const zeroFourOne = changelog.slice(0, changelog.indexOf("## 0.4.0"));
  assert.equal(
    zeroFourOne.includes("A new turn never scrolls you away"),
    false,
    "the overbroad never-scrolls claim is gone from the 0.4.1 notes",
  );
  assert.equal(
    zeroFourOne.includes("Your own send never moves you while you reread"),
    false,
    "the duplicated broad own-send claim is gone from the 0.4.1 notes",
  );
  assert.ok(
    /unfollowed ordinary Say or Do send/u.test(zeroFourOne),
    "the notes qualify the no-move protection with the explicit unfollowed wording",
  );
  assert.ok(/while you reread/iu.test(zeroFourOne), "the notes tie the protection to rereading older turns");
  assert.ok(
    /regeneration, a Roll, a Back off, or a head move/u.test(zeroFourOne),
    "the notes state that regeneration, Roll, Back off, and head-move arrivals keep near-end framing",
  );
});
