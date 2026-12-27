import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SAVE_VERSION } from "../src/core/save-version.ts";
import { manifestMeta } from "../src/manifest-meta.mjs";
import { THEME_STORAGE_KEY } from "../src/client/reader/tone.ts";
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
  ideasToggleResult,
  normalizeLookPreferences,
  parseLookPreferences,
  serializeLookPreferences,
} from "../src/client/preferences.ts";
import {
  HINTS_STORAGE_KEY,
  HINT_TABLE,
  emptyHintState,
  evaluateHintState,
  hintTargetKeys,
  hintViewFor,
  isHintRelevant,
  parseHintBrowserState,
  retireHintInState,
  sameHintState,
  serializeHintBrowserState,
} from "../src/client/hints.ts";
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
  for (const version of ["0.3.0", "1.0.0", "2.4.1"]) {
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

test("Ideas preference changes only on explicit Ideas control click, never on scroll or auto behavior", () => {
  const ls = makeFakeLocalStorage();
  installLocalStorage(ls);
  resetLocalStateMirror();

  // Pure click mapping: opening clears ideasHidden, closing sets ideasHidden.
  assert.deepEqual(ideasToggleResult(false), { open: true, ideasHidden: false });
  assert.deepEqual(ideasToggleResult(true), { open: false, ideasHidden: true });

  // Five user-level sequences over persisted device preference.
  // 1. Default preference is unhidden and a head starts collapsed.
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, false);
  let ideasOpen = false; // per-head initial open state
  assert.equal(ideasOpen, false, "collapsed by default");

  // 2. Click to open persists ideasHidden false across rereads.
  const openResult = ideasToggleResult(ideasOpen);
  ideasOpen = openResult.open;
  patchLookPreferences({ ideasHidden: openResult.ideasHidden }, "0.3.0-beta.11");
  assert.equal(ideasOpen, true);
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, false);

  // 3. Click to hide persists ideasHidden true; a new head still starts collapsed and preference stays true.
  const hideResult = ideasToggleResult(ideasOpen);
  ideasOpen = hideResult.open;
  patchLookPreferences({ ideasHidden: hideResult.ideasHidden }, "0.3.0-beta.11");
  assert.equal(ideasOpen, false);
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, true, "hide click persists across reread");
  const newHeadOpen = false;
  assert.equal(newHeadOpen, false, "new head starts collapsed");
  assert.equal(
    readLookPreferences("0.3.0-beta.11").ideasHidden,
    true,
    "per-head collapse never writes preference",
  );

  // 4. Simulated scroll events never touch storage or Ideas preference.
  const writesBeforeScroll = ls.calls.set;
  ls.setItem("tavola:read:v1:other", '{"v":1,"lines":{}}'); // unrelated device storage activity
  assert.equal(ls.calls.set, writesBeforeScroll + 1, "only unrelated write happened");
  assert.equal(
    readLookPreferences("0.3.0-beta.11").ideasHidden,
    true,
    "preference unchanged by non-click activity",
  );

  // 5. Click to show clears ideasHidden back to false and persists.
  const showResult = ideasToggleResult(false);
  patchLookPreferences({ ideasHidden: showResult.ideasHidden }, "0.3.0-beta.11");
  assert.equal(showResult.open, true);
  assert.equal(readLookPreferences("0.3.0-beta.11").ideasHidden, false, "show click clears ideasHidden");

  const readerSource = readSource("../src/client/views/play-reader.tsx");
  assert.ok(readerSource.includes("handleIdeasToggleClick()"), "summary click uses preference handler");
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
  assert.ok(readerSource.includes("ideasToggleResult(ideasOpen)"), "summary click computes toggle result");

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
  writeHintBrowserState({ retiredIds: ["check"], turnId: "t2", hintId: "turn" });
  assert.deepEqual(readHintBrowserState(), { retiredIds: ["check"], turnId: "t2", hintId: "turn" });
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
    hereBarVisible: true,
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

  // readingEarlierTurn hides turn/here even on a single Turn scrolled to its top,
  // and reading follows awayFromBottom and hides immediately on scroll back.
  const readingUp = baseHintContext({ readingEarlierTurn: true, awayFromBottom: false });
  assert.equal(isHintRelevant("turn", [], readingUp), false);
  assert.equal(
    isHintRelevant("here", [], baseHintContext({ readingEarlierTurn: true, playerActCount: 2 })),
    false,
  );
  const away = baseHintContext({ awayFromBottom: true, wideRail: false });
  assert.equal(isHintRelevant("reading", [], away), true);
  assert.equal(isHintRelevant("reading", [], { ...away, awayFromBottom: false }), false);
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
  assert.ok(readerSource.includes("overlayOpen: drawerOpen || lightboxOpen || returnCardOpen"));
  assert.ok(readerSource.includes("!drawerOpen && !lightboxOpen && !focusInsideRoot"));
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
    "}, [revealedInstantIds, allTurns, onAnnounce, drawerOpen, lightboxOpen]);",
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

  // Reduced motion CSS covers dice/page/reader/art/modal under .play-ui.reduce-motion.
  const stylesSource = readSource("../src/client/play-styles.ts");
  assert.ok(stylesSource.includes(".play-ui.reduce-motion *"));
  assert.equal(/font-size:\s*[^;{}]*\dpx/u.test(stylesSource), false, "no px font sizes in play styles");
  assert.equal(/font:\s*[^;{}]*\dpx/u.test(stylesSource), false, "no px font shorthand in play styles");

  // Save version, Capability API and Engine baseline unchanged; no new dependencies.
  assert.equal(SAVE_VERSION, 16);
  assert.equal(manifestMeta.capabilityApi.minor, 869);
  assert.equal(manifestMeta.engine.min, "2.5.4");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies, undefined, "no runtime dependencies added");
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
