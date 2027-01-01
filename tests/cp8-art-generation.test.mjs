import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  COMPATIBLE_IMAGE_ENGINE_MESSAGE,
  FIGURE_REQUEST_DIMENSIONS,
  HEAD_PORTRAIT_DIMENSIONS,
  REFERENCE_LIKENESS_SENTENCE,
  buildTavolaFigurePrompt,
  buildTavolaPortraitPrompt,
  buildTavolaScenePrompt,
  expectedTavolaPrompt,
  figureEngineRequest,
  firstPublicScenePassage,
  personPaintPlan,
  portraitEngineRequest,
  sceneEngineRequest,
  TAVOLA_PERSON_NEGATIVE_PROMPT,
  TAVOLA_SCENE_NEGATIVE_PROMPT,
} from "../src/core/art-generation.ts";
import { ART_REQUEST_COST_COPY, ART_REQUEST_COST_COPY_TWO } from "../src/core/art.ts";
import {
  backgroundHeartbeatFailureMessage,
  commitFailureCanRetry,
  commitReservedPaintingWithRecovery,
  GENERATION_PROMPT_MISMATCH_MESSAGE,
  decideAfterTavolaPreview,
  paintCloseDecision,
  paintingSavedAnnouncement,
  settleGeneratedPainting,
  verifyGeneratedImagePrompt,
} from "../src/client/art/paint-flow.ts";
import {
  HEAD_SAVED_FULL_BODY_FAILED_COPY,
  PLACE_PAINT_PLAN,
  PORTRAIT_MODE_READ_ERROR_COPY,
  personPaintCostCopy,
  personPaintErrorDisplay,
  personPaintStartAllowed,
  readPortraitMode,
  reserveOptionsForStep,
  runPaintPlan,
  runPersonPainting,
} from "../src/client/art/person-paint-run.ts";
import {
  engineVersionSupportsImageOverrides,
  generateEngineImage,
  hasGenerationFallbackHeader,
  previewEngineImage,
} from "../src/client/art/engine-image.ts";
import { placeArtForSafeSceneTurn } from "../src/client/art/turn-art-source.ts";
import { selectSceneContextTurn } from "../src/client/pure.ts";
import {
  cachedPaintingMeasurementCount,
  clearPaintingMeasurementCacheForTests,
  measurePaintingOnce,
  measurePaintingPixels,
} from "../src/client/art/painting-grade.ts";
import { contrastRatio, deriveHourTone, hexToRgb } from "../src/client/reader/tone.ts";
import { sendActViaUi } from "../scripts/platform/browser-proof.mjs";

function sceneJob() {
  const request = sceneEngineRequest("image-1", {
    premise: "A flooded river city with stone locks and covered markets.",
    tone: "hopeful mystery",
    writingDirections: "Prefer concrete places and restrained detail.",
    artDirection: "Ink and watercolour, readable silhouettes.",
    location: "The Lantern Hall",
    firstPublicScenePassage: "A basalt arch frames the old customs floor.",
  });
  return {
    jobId: "aaaaaaaa-0000-4000-8000-000000000001",
    assetId: "aaaaaaaa-0000-4000-8000-000000000002",
    expectedRevision: 3,
    request,
    expectedPrompt: request.appearance,
    heartbeatAfterMs: 30_000,
    expiresAt: new Date(0).toISOString(),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("Tavola scene and portrait prompts are bounded, complete, neutral-hour, and provider-independent", () => {
  const job = sceneJob();
  assert.equal(job.request.name, "tavola-scene");
  assert.equal(job.request.purpose, "background");
  assert.equal(job.request.promptOverrides[0].id, "background:tavola-scene");
  assert.equal(job.request.promptOverrides[0].prompt, job.request.appearance);
  assert.equal(job.request.promptOverrides[0].negativePrompt, TAVOLA_SCENE_NEGATIVE_PROMPT);
  assert.ok(job.request.appearance.includes("exactly this place: The Lantern Hall"));
  assert.ok(job.request.appearance.includes("Depict no people"));
  assert.ok(job.request.appearance.includes("no words, lettering, logos"));
  assert.ok(job.request.appearance.includes("Do not choose weather"));
  assert.ok(job.request.appearance.includes("temporally ambiguous illumination"));
  assert.ok(job.request.appearance.length < 4000);

  const portrait = buildTavolaPortraitPrompt({
    personName: "Nerissa",
    role: "Harbor warden",
    appearance: "Grey coat and brass lantern.",
    premise: "A river city.",
    tone: "mystery",
    artDirection: "Ink and watercolour.",
  });
  assert.ok(
    portrait.includes(
      "Paint one close-up head portrait of Nerissa, one person shown once in a single image.",
    ),
  );
  assert.ok(portrait.includes("The face fills the entire frame"));
  assert.ok(portrait.includes("Backdrop that suits the setting, narrow depth of field."));
  // No reference sentence when no reference image is sent.
  assert.equal(portrait.includes("reference image"), false);
  const request = portraitEngineRequest(
    "image-1",
    {
      personName: "Nerissa",
      role: "Harbor warden",
      appearance: "Grey coat and brass lantern.",
      premise: "A river city.",
      tone: "mystery",
      artDirection: "Ink and watercolour.",
    },
    ["one", "two", "three", "four", "five"],
  );
  assert.deepEqual(request.referenceImages, ["one", "two", "three", "four"]);
  assert.equal(request.promptOverrides[0].id, "avatar:tavola-portrait");
  // The prompt reads the final reference array actually included on the request.
  assert.ok(request.appearance.includes(REFERENCE_LIKENESS_SENTENCE));
  assert.equal(request.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);

  const passage = firstPublicScenePassage(
    `First fixed arch. ${"x".repeat(900)}\n\nSecond paragraph is omitted.`,
  );
  assert.ok([...passage].length <= 700);
  assert.equal(passage.includes("Second paragraph"), false);
  const withoutSpeech = firstPublicScenePassage(
    'Stone arch. "Keep watch," the warden says. “Leave now,” you answer.',
  );
  assert.equal(withoutSpeech.includes("Keep watch"), false);
  assert.equal(withoutSpeech.includes("Leave now"), false);
  assert.ok(withoutSpeech.includes("Stone arch"));
  assert.ok(withoutSpeech.includes("the warden says"));
});

test("free preview checks errors without equality; review shows Tavola's own prompt", async () => {
  const job = sceneJob();
  let previews = 0;
  const gateway = {
    async preview(request) {
      previews += 1;
      assert.equal(request, job.request);
      return { prompt: "stock Engine preview ignores promptOverrides", negativePrompt: "stock negative" };
    },
  };
  const review = await decideAfterTavolaPreview(job, gateway, true);
  assert.deepEqual(review, {
    action: "review",
    prompt: job.request.appearance,
    negativePrompt: TAVOLA_SCENE_NEGATIVE_PROMPT,
  });
  const automatic = await decideAfterTavolaPreview(job, gateway, false);
  assert.equal(automatic.action, "generate");
  assert.equal(previews, 2, "a stock preview mismatch does not block generation");
  await assert.rejects(
    decideAfterTavolaPreview(
      job,
      {
        preview: async () => {
          throw new Error("preview unavailable");
        },
      },
      false,
    ),
    /preview unavailable/u,
  );
});

test("reported generation prompt must match exactly; absent prompt uses source-based verification", () => {
  const job = sceneJob();
  assert.deepEqual(verifyGeneratedImagePrompt(job, job.request.appearance), { ok: true });
  assert.deepEqual(verifyGeneratedImagePrompt(job, undefined), { ok: true });
  assert.deepEqual(verifyGeneratedImagePrompt(job, ""), { ok: true });
  assert.deepEqual(verifyGeneratedImagePrompt(job, ` ${job.request.appearance}`), {
    ok: false,
    message: GENERATION_PROMPT_MISMATCH_MESSAGE,
  });
  assert.deepEqual(verifyGeneratedImagePrompt(job, "an Engine substitute"), {
    ok: false,
    message: GENERATION_PROMPT_MISMATCH_MESSAGE,
  });
  assert.ok(GENERATION_PROMPT_MISMATCH_MESSAGE.includes("requested image was charged and discarded"));
  assert.equal(
    COMPATIBLE_IMAGE_ENGINE_MESSAGE.includes("charged and discarded"),
    false,
    "pre-generation compatibility failures make no charge claim",
  );
});

test("portrait reference copy distinguishes review from immediate generation", () => {
  const dialog = readFileSync(new URL("../src/client/art/paint-dialog.tsx", import.meta.url), "utf8");
  const copy = dialog.replace(/\s+/gu, " ");
  assert.ok(copy.includes("With prompt review on, the reference count shows before the request."));
  assert.ok(copy.includes("Otherwise it shows while the request runs."));
  assert.equal(copy.includes("once the request is reserved, before you request an image"), false);
});

test("close during review/request/error is explicit and a new Paint target cannot inherit old bytes", () => {
  assert.equal(paintCloseDecision("review", false), "close");
  assert.equal(paintCloseDecision("error", false), "close");
  assert.equal(paintCloseDecision("requesting", false), "confirm-discard");
  assert.equal(paintCloseDecision("error", true), "confirm-discard");
  assert.equal(paintCloseDecision("committing", true), "wait-for-commit");
  assert.equal(paintCloseDecision("saved", true), "close");
});

test("Art Off keeps the active-request discard dialog visible", () => {
  const styles = readFileSync(new URL("../src/client/play-styles.ts", import.meta.url), "utf8");
  const dialog = readFileSync(new URL("../src/client/art/paint-dialog.tsx", import.meta.url), "utf8");
  assert.ok(
    styles.includes(
      '.play-ui[data-art="off"] .art-lightbox:not(.paint-dialog) { display: none !important; }',
    ),
    "Art Off hides the art lightbox but not the Paint dialog",
  );
  assert.equal(
    styles.includes('.play-ui[data-art="off"] .art-lightbox { display: none !important; }'),
    false,
  );
  assert.ok(dialog.includes('className="paint-dialog"'));
  assert.ok(dialog.includes('data-testid="paint-discard-confirmation"'));
});

test("CP8 console accounting allows only intentional restart network errors", async () => {
  const { isExpectedCp8ConsoleError } = await import("../scripts/platform/flows/cp8-art-generation.mjs");
  const refused = "Failed to load resource: net::ERR_CONNECTION_REFUSED";
  const conflict = "Failed to load resource: the server responded with a status of 409 (Conflict)";
  assert.equal(typeof isExpectedCp8ConsoleError, "function");
  assert.equal(isExpectedCp8ConsoleError(refused, "watched"), false);
  assert.equal(isExpectedCp8ConsoleError(conflict, "watched"), false);
  assert.equal(isExpectedCp8ConsoleError(refused, "engine-restart"), true);
  assert.equal(isExpectedCp8ConsoleError(conflict, "engine-restart"), false);
  assert.equal(isExpectedCp8ConsoleError(refused, "restart-heartbeat"), true);
  assert.equal(isExpectedCp8ConsoleError(conflict, "restart-heartbeat"), true);
  assert.equal(isExpectedCp8ConsoleError("Unexpected script error", "restart-heartbeat"), false);
});

test("preview and generation fetch bodies both forward positive and negative overrides", async () => {
  const job = sceneJob();
  const bodies = [];
  const fallbackNotice = encodeURIComponent(
    JSON.stringify({
      category: "illustrator",
      connectionId: "fallback-connection",
      connectionName: "Fallback image connection",
      model: "fallback-model",
      failed: {
        connectionId: "primary-connection",
        connectionName: "Primary image connection",
        model: "primary-model",
        reason: "timeout",
        status: 504,
      },
    }),
  );
  assert.equal(hasGenerationFallbackHeader(fallbackNotice), true);
  assert.equal(hasGenerationFallbackHeader("true"), true, "older simple header values remain valid");
  assert.equal(hasGenerationFallbackHeader(""), false);
  assert.equal(hasGenerationFallbackHeader(null), false);
  const fetchImpl = async (url, init) => {
    if (url === "/api/health") {
      return new Response(JSON.stringify({ status: "ok", version: "2.5.4" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    bodies.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith("/preview")) {
      return new Response(
        JSON.stringify({
          items: [{ prompt: "stock preview prompt", negativePrompt: "stock preview negative" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ image: "data:image/png;base64,AAAA", prompt: job.request.appearance }),
      {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Marinara-Fallback-Used": fallbackNotice },
      },
    );
  };
  await previewEngineImage(job.request, { fetchImpl });
  const generated = await generateEngineImage(job.request, { fetchImpl });
  assert.equal(generated.usedFallback, true, "encoded JSON fallback response header is preserved");
  assert.equal(bodies.length, 2);
  for (const entry of bodies) {
    assert.deepEqual(entry.body.promptOverrides, [
      {
        id: "background:tavola-scene",
        prompt: job.request.appearance,
        negativePrompt: TAVOLA_SCENE_NEGATIVE_PROMPT,
      },
    ]);
  }
  assert.ok(bodies[0].url.endsWith("/preview"));
  assert.equal(bodies[1].url, "/api/characters/avatar-generation");
  assert.deepEqual(verifyGeneratedImagePrompt(job, generated.prompt), { ok: true });
});

test("Horde evidence uses the same encoded fallback-header predicate as the client", () => {
  const source = readFileSync(new URL("../scripts/ops/cp8-horde-soak.mjs", import.meta.url), "utf8");
  assert.ok(source.includes('from "../../src/client/art/engine-image.ts"'));
  assert.ok(source.includes('hasGenerationFallbackHeader(response.headers()["x-marinara-fallback-used"])'));
  assert.equal(source.includes("/^(?:true|1)$/"), false);
});

test("Horde evidence records requested, returned, committed, and displayed dimensions", () => {
  const source = readFileSync(new URL("../scripts/ops/cp8-horde-soak.mjs", import.meta.url), "utf8");
  for (const pin of [
    "requestedWidth: request?.width",
    "returnedWidth: payload?.width",
    "report.commitEvidence.push",
    "naturalWidth: img.naturalWidth",
    "widthAttribute: img.getAttribute",
    "objectFit: style.objectFit",
    "objectPosition: style.objectPosition",
    "imageRendering: style.imageRendering",
    "domMatchesCommit",
    "domMatchesCommittedDimensions",
    "report.dimensionEvidenceComplete",
  ]) {
    assert.ok(source.includes(pin), `missing dimension evidence pin: ${pin}`);
  }
});

test("unknown and older Engine versions fail closed before generation", async () => {
  assert.equal(engineVersionSupportsImageOverrides("2.5.4"), true);
  assert.equal(engineVersionSupportsImageOverrides("2.5.4-beta.1"), false);
  assert.equal(engineVersionSupportsImageOverrides("2.5.3"), false);
  assert.equal(engineVersionSupportsImageOverrides("3.0.0"), true);
  assert.equal(engineVersionSupportsImageOverrides("unknown"), false);
  assert.equal(engineVersionSupportsImageOverrides(undefined), false);
  let generationCalls = 0;
  const fetchImpl = async (url) => {
    if (url === "/api/health") {
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    generationCalls += 1;
    return new Response(JSON.stringify({ image: "data:image/png;base64,AAAA" }), { status: 200 });
  };
  await assert.rejects(generateEngineImage(sceneJob().request, { fetchImpl }), /compatible Engine/u);
  assert.equal(generationCalls, 0);
});

test("safe ambient place art selects old context for staged reveal and unread return", () => {
  const oldPlace = { assetId: "old-place", url: "/old", width: 10, height: 10 };
  const newPlace = { assetId: "new-place", url: "/new", width: 10, height: 10 };
  const views = {
    old: { turnId: "old", placeKey: "old", place: oldPlace, portraits: {} },
    new: { turnId: "new", placeKey: "new", place: newPlace, portraits: {} },
  };
  const oldTurn = { id: "old", storyPoint: 1 };
  const newTurn = { id: "new", storyPoint: 2 };
  const staged = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: true,
    instantPreStagedTurn: oldTurn,
    latestLiveTurnHidden: false,
    preferredTurn: newTurn,
    lastReadTurn: oldTurn,
  });
  const unread = selectSceneContextTurn({
    isLiveView: true,
    instantStaged: false,
    instantPreStagedTurn: null,
    latestLiveTurnHidden: true,
    preferredTurn: newTurn,
    lastReadTurn: oldTurn,
  });
  assert.equal(placeArtForSafeSceneTurn(views, staged), oldPlace, "staged reveal keeps pre-staged art");
  assert.equal(placeArtForSafeSceneTurn(views, unread), oldPlace, "unread return keeps last-read art");
  assert.equal(placeArtForSafeSceneTurn(views, newTurn), newPlace, "revealed/read context can advance");
  assert.equal(placeArtForSafeSceneTurn(views, null), null);
});

test("invalid image commits have no retry while CAS and transient saves keep same-image recovery", () => {
  assert.equal(
    commitFailureCanRetry({ mapped: { kind: "validation", message: "Only PNG, JPEG, or WebP" } }),
    false,
  );
  assert.equal(
    commitFailureCanRetry({ mapped: { kind: "conflict", message: "The painting target changed." } }),
    false,
  );
  assert.equal(
    commitFailureCanRetry({ mapped: { kind: "conflict", message: "The campaign changed." } }),
    true,
  );
  assert.equal(commitFailureCanRetry({ mapped: { kind: "server", message: "Write failed." } }), true);
  assert.equal(paintingSavedAnnouncement(false), "Painting saved.");
  assert.equal(paintingSavedAnnouncement(true), "Painting saved using the fallback connection.");
});

test("background heartbeat rejection during generation holds bytes for explicit same-job recovery", async () => {
  const job = sceneJob();
  const generation = deferred();
  const heartbeat = deferred();
  let backgroundFailed = false;
  let retained = null;
  let commitCalls = 0;
  let refreshCalls = 0;
  const running = settleGeneratedPainting(generation.promise, {
    isCurrent: () => true,
    verify: () => ({ ok: true }),
    retain: (generated) => {
      retained = generated;
    },
    backgroundHeartbeatFailed: () => backgroundFailed,
    commit: async () => {
      commitCalls += 1;
      return { assetId: "unexpected" };
    },
    onCommitted: async () => {
      refreshCalls += 1;
    },
  });
  const observedHeartbeat = heartbeat.promise.catch(() => {
    backgroundFailed = true;
  });
  heartbeat.reject(new Error("HTTP 409"));
  await observedHeartbeat;
  generation.resolve({ image: "data:image/png;base64,AAAA", usedFallback: true });
  const outcome = await running;
  assert.equal(outcome.status, "held");
  assert.ok(retained, "valid returned bytes are retained before the background-failure check");
  assert.equal(retained.image, "data:image/png;base64,AAAA");
  assert.equal(retained.usedFallback, true);
  assert.equal(commitCalls, 0, "late generation does not auto-commit after heartbeat failure");
  assert.equal(refreshCalls, 0);

  const revisions = [];
  const recovered = await commitReservedPaintingWithRecovery(job, retained.image, {
    isCurrent: () => true,
    commit: async (revision) => {
      revisions.push(revision);
      return { assetId: "asset-1" };
    },
    refresh: async () => {
      refreshCalls += 1;
      return null;
    },
  });
  assert.equal(recovered.assetId, "asset-1");
  assert.deepEqual(revisions, [job.expectedRevision], "explicit recovery uses the same job and bytes");
  assert.equal(refreshCalls, 0);
  const message = backgroundHeartbeatFailureMessage("requesting", false);
  assert.ok(message.includes("image request is running"));
  assert.equal(message.includes("No new image was requested"), false);
});

test("background heartbeat rejection during a started commit still settles and refreshes success", async () => {
  const commit = deferred();
  const commitStarted = deferred();
  const heartbeat = deferred();
  let backgroundFailed = false;
  const retained = [];
  const refreshed = [];
  const running = settleGeneratedPainting(Promise.resolve({ image: "data:image/png;base64,BBBB" }), {
    isCurrent: () => true,
    verify: () => ({ ok: true }),
    retain: (generated) => retained.push(generated),
    backgroundHeartbeatFailed: () => backgroundFailed,
    commit: () => {
      commitStarted.resolve();
      return commit.promise;
    },
    onCommitted: async (result) => {
      refreshed.push(result.assetId);
    },
  });
  await commitStarted.promise;
  const observedHeartbeat = heartbeat.promise.catch(() => {
    backgroundFailed = true;
  });
  heartbeat.reject(new Error("HTTP 409"));
  await observedHeartbeat;
  commit.resolve({ assetId: "asset-2" });
  const outcome = await running;
  assert.equal(outcome.status, "committed");
  assert.equal(retained.length, 1);
  assert.deepEqual(refreshed, ["asset-2"], "success still reaches the refresh callback");
  const message = backgroundHeartbeatFailureMessage("committing", true);
  assert.ok(message.includes("current commit can finish"));
  assert.equal(message.includes("No new image was requested"), false);
});

test("background heartbeat rejection during CAS retry preserves bytes and the success refresh", async () => {
  const job = sceneJob();
  const firstCommit = deferred();
  const refresh = deferred();
  const retryCommit = deferred();
  const firstStarted = deferred();
  const refreshStarted = deferred();
  const retryStarted = deferred();
  const heartbeat = deferred();
  let backgroundFailed = false;
  let refreshCalls = 0;
  const commits = [];
  const refreshed = [];
  const running = settleGeneratedPainting(Promise.resolve({ image: "same-image-bytes" }), {
    isCurrent: () => true,
    verify: () => ({ ok: true }),
    retain: () => undefined,
    backgroundHeartbeatFailed: () => backgroundFailed,
    commit: (image) =>
      commitReservedPaintingWithRecovery(job, image, {
        isCurrent: () => true,
        commit: (revision) => {
          commits.push({ image, revision });
          if (commits.length === 1) {
            firstStarted.resolve();
            return firstCommit.promise;
          }
          retryStarted.resolve();
          return retryCommit.promise;
        },
        refresh: () => {
          refreshCalls += 1;
          refreshStarted.resolve();
          return refresh.promise;
        },
      }),
    onCommitted: async (result) => {
      refreshed.push(result.assetId);
    },
  });
  await firstStarted.promise;
  firstCommit.reject({
    mapped: { kind: "conflict", message: "The campaign changed.", currentRevision: 7 },
  });
  await refreshStarted.promise;
  refresh.resolve(7);
  await retryStarted.promise;
  const observedHeartbeat = heartbeat.promise.catch(() => {
    backgroundFailed = true;
  });
  heartbeat.reject(new Error("HTTP 409"));
  await observedHeartbeat;
  retryCommit.resolve({ assetId: "asset-cas" });
  const outcome = await running;
  assert.equal(outcome.status, "committed");
  assert.equal(refreshCalls, 1);
  assert.deepEqual(commits, [
    { image: "same-image-bytes", revision: job.expectedRevision },
    { image: "same-image-bytes", revision: 7 },
  ]);
  assert.deepEqual(refreshed, ["asset-cas"]);
});

test("pixel measurement covers black/white/chroma extremes and transparent failure", () => {
  const black = measurePaintingPixels(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]));
  assert.equal(black.peakLuminance, 0);
  assert.deepEqual(black.peakRgb, [0, 0, 0]);
  assert.equal(black.lightPeakLuminance, 0);
  assert.equal(black.meanLuminance, 0);
  assert.ok(black.chroma < 0.001);
  const white = measurePaintingPixels(new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]));
  assert.equal(white.peakLuminance, 1);
  assert.deepEqual(white.peakRgb, [255, 255, 255]);
  assert.equal(white.lightPeakLuminance, 1);
  assert.equal(white.meanLuminance, 1);
  assert.ok(white.chroma < 0.001);
  const red = measurePaintingPixels(new Uint8ClampedArray([255, 0, 0, 255]));
  assert.deepEqual(red.peakRgb, [255, 0, 0]);
  assert.ok(red.chroma > 0.1);
  assert.ok(red.hue > 20 && red.hue < 40);
  assert.equal(measurePaintingPixels(new Uint8ClampedArray([0, 0, 0, 0])), null);
  assert.equal(measurePaintingPixels(new Uint8ClampedArray([1, 2, 3])), null);
});

test("true maximum highlights keep every text color readable on the actual dark painting ground", () => {
  const bimodalPixels = new Uint8ClampedArray(21 * 4);
  bimodalPixels.fill(0);
  for (let index = 0; index < 21; index += 1) bimodalPixels[index * 4 + 3] = 255;
  bimodalPixels.set([255, 255, 255, 255], 20 * 4);
  const bimodal = measurePaintingPixels(bimodalPixels);
  assert.equal(bimodal.peakLuminance, 1, "one bright pixel in 21 is the true maximum");
  assert.deepEqual(bimodal.peakRgb, [255, 255, 255]);
  assert.equal(bimodal.lightPeakLuminance, 0, "Light mode keeps the legacy 95th-percentile value");
  assert.ok(bimodal.meanLuminance > 0.04 && bimodal.meanLuminance < 0.05);
  const legacyLight = deriveHourTone("light", "night", { grade: bimodal, paint: "sharp" });
  assert.equal(
    legacyLight.paintingLayer.brightness,
    4,
    "Light brightness stays at the legacy value instead of using the true peak",
  );

  const smallHighlights = [
    ["lantern", [255, 196, 128]],
    ["window", [156, 208, 255]],
    ["moon", [242, 242, 238]],
  ].map(([name, highlight]) => {
    const pixels = new Uint8ClampedArray(48 * 48 * 4);
    for (let index = 0; index < 48 * 48; index += 1) pixels.set([16, 18, 22, 255], index * 4);
    for (let index = 0; index < 9; index += 1) {
      pixels.set([...highlight, 255], (1000 + index) * 4);
    }
    const grade = measurePaintingPixels(pixels);
    assert.deepEqual(grade.peakRgb, highlight, `${name} highlight RGB survives measurement`);
    assert.ok(grade.lightPeakLuminance < grade.peakLuminance, `${name} keeps distinct Light exposure`);
    return grade;
  });
  const grades = [
    measurePaintingPixels(new Uint8ClampedArray([0, 0, 0, 255])),
    measurePaintingPixels(new Uint8ClampedArray([255, 255, 255, 255])),
    measurePaintingPixels(new Uint8ClampedArray([255, 0, 200, 255])),
    bimodal,
    ...smallHighlights,
  ];
  const textRules = [
    ["--ink", 7],
    ["--prose", 7],
    ["--muted", 5],
    ["--faint", 4.5],
    ["--amber", 4.6],
    ["--amber-bright", 4.6],
    ["--say", 4.6],
    ["--spk1", 5.3],
    ["--spk2", 5.3],
    ["--spk3", 5.3],
    ["--speech", 5.3],
    ["--spk4", 5.3],
    ["--sage", 5.3],
    ["--miss", 5.3],
  ];
  for (const mode of ["dark", "light"]) {
    for (const hour of ["morning", "afternoon", "evening", "night"]) {
      const neutral = deriveHourTone(mode, hour);
      assert.equal(neutral.paintingLayer, null);
      assert.ok(neutral.audit.ink >= 7);
      for (const grade of grades) {
        for (const paint of ["off", "sharp", "light", "medium", "heavy"]) {
          const tone = deriveHourTone(mode, hour, { grade, paint });
          assert.equal(tone.mode, mode);
          assert.equal(tone.hour, hour);
          assert.ok(tone.audit.ink >= 7, `${mode} ${hour} ${paint} ink ${tone.audit.ink}`);
          assert.ok(tone.audit.soft >= 5);
          assert.ok(tone.audit.faint >= 4.5);
          assert.ok(tone.audit.accent >= 4.6);
          assert.ok(tone.audit.voices >= 5.3);
          if (paint === "off") {
            assert.equal(tone.paintingLayer, null);
            continue;
          }
          assert.ok(tone.paintingLayer.opacity > 0 && tone.paintingLayer.opacity <= 0.38);
          assert.ok(Number.isFinite(tone.paintingLayer.brightness));
          assert.ok(tone.paintingLayer.blurPx >= 0);
          if (mode !== "dark") continue;

          // Independent of the solver's modelled ground: composite the measured
          // highlight through the actual layer values over the actual page.
          const page = hexToRgb(tone.vars["--bg"]);
          const layer = tone.paintingLayer;
          const ground = grade.peakRgb.map((channel, index) =>
            Math.round(
              Math.round(channel * layer.brightness) * layer.opacity + page[index] * (1 - layer.opacity),
            ),
          );
          for (const [variable, floor] of textRules) {
            const ratio = contrastRatio(hexToRgb(tone.vars[variable]), ground);
            assert.ok(
              ratio >= floor,
              `${hour} ${paint} ${variable} ${ratio.toFixed(3)} < ${floor} on ${ground}; peak ${grade.peakRgb}`,
            );
          }
        }
      }
    }
  }

  const missingPeakRgb = deriveHourTone("dark", "night", {
    grade: { hue: 40, chroma: 0.1, peakLuminance: 1, meanLuminance: 0.5 },
    paint: "sharp",
  });
  assert.equal(missingPeakRgb.paintingLayer, null, "incomplete grade shapes stay neutral");
});

test("same-origin measurement caches by asset ID and canvas failure stays neutral", async () => {
  clearPaintingMeasurementCacheForTests();
  const previousWindow = globalThis.window;
  const previousImage = globalThis.Image;
  const previousDocument = globalThis.document;
  try {
    globalThis.window = { location: { href: "https://example.test/play", origin: "https://example.test" } };
    globalThis.Image = class {
      set src(value) {
        this._src = value;
        this.naturalWidth = 32;
        this.naturalHeight = 20;
        queueMicrotask(() => this.onload?.());
      }
    };
    globalThis.document = {
      createElement(name) {
        assert.equal(name, "canvas");
        return { width: 0, height: 0, getContext: () => null };
      },
    };
    const first = measurePaintingOnce("asset-canvas-fail", "/api/tavola/campaigns/c/art/a.png");
    const second = measurePaintingOnce("asset-canvas-fail", "/api/tavola/campaigns/c/art/a.png");
    assert.equal(first, second, "same asset ID shares one in-flight measurement");
    const result = await first;
    assert.equal(result.grade, null);
    assert.equal(cachedPaintingMeasurementCount(), 1);
    const external = await measurePaintingOnce("asset-external", "https://other.invalid/image.png");
    assert.equal(external.grade, null);
    assert.equal(cachedPaintingMeasurementCount(), 2);
  } finally {
    clearPaintingMeasurementCacheForTests();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("platform act helper waits for an enabled composer before replacing a retained draft", async () => {
  const action = { kind: "say", text: "Next explicit action" };
  const state = {
    text: "Unsubmitted opening idea",
    disabledReads: 0,
    fills: [],
    focused: [],
    keyPresses: [],
  };
  const composerText = {
    waitFor: async () => undefined,
    inputValue: async () => state.text,
    isDisabled: async () => {
      state.disabledReads += 1;
      return state.disabledReads === 1;
    },
    fill: async (value) => {
      state.fills.push(value);
      state.text = value;
    },
  };
  const element = {
    locator(selector) {
      if (selector === '[data-testid="turn-page-button"]') return { count: async () => 0 };
      if (selector === '[data-testid="composer-text"]') return composerText;
      if (selector === `[data-testid="composer-kind-${action.kind}"]`) {
        return {
          waitFor: async () => undefined,
          focus: async () => {
            state.focused.push(selector);
          },
        };
      }
      if (selector === '[data-testid="composer-send"]') {
        return {
          waitFor: async () => undefined,
          isDisabled: async () => false,
          focus: async () => {
            state.focused.push(selector);
          },
        };
      }
      throw new Error(`Unexpected selector: ${selector}`);
    },
  };
  const response = {
    status: () => 202,
    json: async () => ({ status: "committed" }),
    request: () => ({ postDataJSON: () => ({ action }) }),
  };
  const page = {
    locator: () => ({ first: () => element }),
    waitForResponse: async () => response,
    on: () => undefined,
    off: () => undefined,
    keyboard: {
      press: async (key) => {
        state.keyPresses.push(key);
      },
    },
  };

  const result = await sendActViaUi(page, action);
  assert.equal(result.status, 202);
  assert.ok(state.disabledReads >= 2, "helper waits for the composer to become enabled");
  assert.deepEqual(
    state.focused,
    [`[data-testid="composer-kind-${action.kind}"]`, '[data-testid="composer-send"]'],
    "helper focuses the kind radio and Send control for keyboard activation",
  );
  assert.deepEqual(state.keyPresses, ["Space", "Enter"], "helper uses Space for kind and Enter for Send");
  assert.deepEqual(state.fills, [action.text], "explicit fill replaces the retained draft");
});

test("finite-story flow reveals a staged instant Roll before composing the next action", () => {
  const source = readFileSync(new URL("../scripts/platform/flows/story-end.mjs", import.meta.url), "utf8");
  const rollGuard = source.indexOf("const stagedRoll = element.locator");
  const rollClick = source.indexOf("await stagedRoll.click();", rollGuard);
  const cardGone = source.indexOf('waitFor({ state: "detached", timeout: 10_000 })', rollClick);
  const nextAct = source.indexOf("const actUi = await browserProof.sendActViaUi", cardGone);
  assert.ok(rollGuard > 0 && rollClick > rollGuard && cardGone > rollClick && nextAct > cardGone);
});

test("r20 large floated known-speaker faces replace inline circles and Paint has one explicit generate seam", () => {
  const shared = readFileSync(new URL("../src/client/views/shared.tsx", import.meta.url), "utf8");
  const speakerProse = readFileSync(
    new URL("../src/client/views/speaker-prose.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(speakerProse.includes("speakerFaceQForParagraph(paragraphQs, faceResolutions)"));
  assert.ok(speakerProse.includes('<div className="voice">'));
  assert.equal(
    shared.includes("{speakerFaceResolutions ? <SpeakerFace"),
    false,
    "no inline face in the label wrapper",
  );
  const styles = readFileSync(new URL("../src/client/play-styles.ts", import.meta.url), "utf8");
  assert.ok(styles.includes("float: left; position: relative; width: 112px; height: 140px"));
  assert.ok(styles.includes("width: 76px; height: 95px"));
  assert.equal(styles.includes("width: 28px; height: 28px; margin: 0 4px 0 0;"), false);
  assert.equal(styles.includes("border-radius: 50%; overflow: hidden"), false);
  assert.ok(styles.includes("position: absolute; inset: 0; opacity: 0; pointer-events: none;"));
  assert.equal(
    styles.includes("inset: -120px"),
    false,
    "decorative paint stays inside the overflow proof bounds",
  );

  const dialog = readFileSync(new URL("../src/client/art/paint-dialog.tsx", import.meta.url), "utf8");
  // One shared runner drives both targets: the dialog keeps no inline preview
  // or generation pipeline of its own.
  assert.equal(dialog.includes("decideAfterTavolaPreview("), false, "no inline preview pipeline");
  assert.equal(dialog.includes("settleGeneratedPainting("), false, "no inline generation pipeline");
  assert.equal(dialog.includes("verifyGeneratedImagePrompt("), false);
  assert.ok(dialog.includes("runPaintPlan("), "place painting uses the shared runner");
  assert.ok(dialog.includes("runPersonPainting("), "person painting uses the shared runner");
  // Every generation call goes through the stubbable gateway seam in the one
  // shared deps factory; none calls the Engine route directly.
  assert.equal((dialog.match(/engineImageGateway\.generate\(/gu) ?? []).length, 1);
  assert.equal(dialog.includes("generateEngineImage("), false);
  assert.ok(dialog.includes("backgroundHeartbeatFailed: (job) => backgroundHeartbeatFailureRef.current"));
  assert.ok(dialog.includes("commitReservedPaintingWithRecovery(reserved, image,"));
  assert.ok(dialog.includes("Opening or re-entering the dialog reads only the existing place pool"));
  const foundation = readFileSync(new URL("../src/client/art/art-foundation.tsx", import.meta.url), "utf8");
  assert.equal(foundation.includes("On-demand painting is not offered"), false);
});

test("figure prompts and requests carry the binding framings, dimensions, and head placement", () => {
  const input = {
    personName: "Maren Ost",
    role: "Harbor warden",
    appearance: "Grey coat, brass lantern, short beard.",
    premise: "A flooded river city.",
    tone: "hopeful mystery",
    artDirection: "Ink and watercolour.",
  };
  assert.deepEqual(FIGURE_REQUEST_DIMENSIONS, {
    "three-quarter": { width: 768, height: 1152 },
    "full-body": { width: 768, height: 1344 },
  });
  // One-image mode: a three-quarter figure with the head near the top, centred, and unobscured.
  const threeQuarter = figureEngineRequest("image-1", input, "three-quarter");
  assert.deepEqual([threeQuarter.name, threeQuarter.purpose], ["tavola-figure", "avatar"]);
  assert.deepEqual([threeQuarter.width, threeQuarter.height], [768, 1152]);
  assert.equal(threeQuarter.promptOverrides[0].id, "avatar:tavola-figure");
  assert.equal(threeQuarter.promptOverrides[0].prompt, threeQuarter.appearance);
  assert.equal(threeQuarter.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(expectedTavolaPrompt(threeQuarter), threeQuarter.appearance);
  assert.ok(
    ["head to about the knees", "near the top of the image", "centred horizontally", "unobscured"].every(
      (phrase) => threeQuarter.appearance.includes(phrase),
    ),
    "head placement phrases",
  );
  assert.ok(
    threeQuarter.appearance.includes(
      "Paint one three-quarter figure of Maren Ost, one person shown once in a single image.",
    ),
  );
  // No reference sentence when no reference image is sent.
  assert.equal(threeQuarter.appearance.includes("reference image"), false);
  assert.equal(threeQuarter.referenceImages, undefined);
  // Two-image mode step two: a full-body figure referencing the committed head.
  const headBase64 = Buffer.from("head-bytes").toString("base64");
  const fullBody = figureEngineRequest("image-1", input, "full-body", [headBase64]);
  assert.deepEqual([fullBody.width, fullBody.height], [768, 1344]);
  assert.deepEqual(fullBody.referenceImages, [headBase64]);
  assert.ok(fullBody.appearance.includes("from head to feet"));
  assert.ok(fullBody.appearance.includes("keep the face and hair consistent with it"));
  assert.ok(
    fullBody.appearance.includes(
      "Paint one full-body figure of Maren Ost, one person shown once in a single image.",
    ),
  );
  assert.ok(
    fullBody.appearance.includes(
      "No second person, no inset or smaller copy of the person, no extra views of the same person.",
    ),
  );
  assert.ok(fullBody.appearance.includes("Backdrop that suits the setting, narrow depth of field."));
  assert.equal(fullBody.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(expectedTavolaPrompt(fullBody), fullBody.appearance);
  // A full-body request without references carries no reference sentence.
  const fullBodyNoRef = figureEngineRequest("image-1", input, "full-body");
  assert.equal(fullBodyNoRef.referenceImages, undefined);
  assert.equal(fullBodyNoRef.appearance.includes("reference image"), false);
  // The prompt builder stays bounded, and the head portrait request uses the shared square size.
  const bounded = buildTavolaFigurePrompt({ ...input, appearance: "x".repeat(5000) }, "three-quarter");
  assert.ok(bounded.length < 5000);
  const portrait = portraitEngineRequest("image-1", input);
  assert.deepEqual(
    [portrait.name, portrait.width, portrait.height],
    ["tavola-portrait", HEAD_PORTRAIT_DIMENSIONS.width, HEAD_PORTRAIT_DIMENSIONS.height],
  );
  assert.deepEqual([portrait.width, portrait.height], [1024, 1024]);
  assert.equal(portrait.promptOverrides[0].id, "avatar:tavola-portrait");
  assert.equal(portrait.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
});

test("personPaintPlan maps the existing Portraits setting values to the request sequence", () => {
  assert.deepEqual(personPaintPlan("one"), [
    { kind: "figure", framing: "three-quarter", width: 768, height: 1152, reference: "owner" },
  ]);
  assert.deepEqual(personPaintPlan("two"), [
    {
      kind: "portrait",
      width: HEAD_PORTRAIT_DIMENSIONS.width,
      height: HEAD_PORTRAIT_DIMENSIONS.height,
      reference: "owner",
    },
    { kind: "figure", framing: "full-body", width: 768, height: 1344, reference: "committed-head" },
  ]);
  // The head step and the head request share one dimensions constant.
  assert.deepEqual(
    [personPaintPlan("two")[0].width, personPaintPlan("two")[0].height],
    [HEAD_PORTRAIT_DIMENSIONS.width, HEAD_PORTRAIT_DIMENSIONS.height],
  );
});

// Fake paint-flow seam harness for the person-painting orchestration. Every
// call is recorded; generation tracks in-flight count; failures are scripted
// per call index.
function paintHarness(script = {}) {
  const calls = {
    reserve: [],
    preview: [],
    heartbeat: [],
    generate: [],
    commit: [],
    review: [],
    committed: [],
    phases: [],
  };
  let jobCounter = 0;
  let active = 0;
  let maxActive = 0;
  return {
    calls,
    maxActive: () => maxActive,
    deps: {
      isCurrent: () => true,
      reviewBeforeSend: () => script.reviewBeforeSend === true,
      heartbeat: async (job) => {
        calls.heartbeat.push(job.jobId);
        if (script.heartbeatFailsAt === calls.heartbeat.length) throw new Error("heartbeat failed");
      },
      preview: async (job) => {
        calls.preview.push(job.jobId);
        return { prompt: "stock preview" };
      },
      generate: async (job) => {
        calls.generate.push(job.jobId);
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          if (script.generateFailsAt === calls.generate.length) throw new Error("generation failed");
          return { image: "data:image/png;base64," + job.jobId };
        } finally {
          active -= 1;
        }
      },
      commit: async (job, image) => {
        calls.commit.push({ jobId: job.jobId, image });
        if (script.commitConflictsOnce && calls.commit.length === 1) {
          throw { mapped: { kind: "conflict", currentRevision: 9 } };
        }
        return {
          asset: {
            id: job.assetId,
            kind: job.jobId.includes("head") ? "portrait" : "figure",
            url: "/art/" + job.assetId,
          },
          revision: calls.commit.length,
        };
      },
      backgroundHeartbeatFailed: () => false,
      confirmReview: async (job, prompt) => {
        calls.review.push({ jobId: job.jobId, prompt });
        return script.declineReview !== true;
      },
      onPhase: (phase, stepIndex) => calls.phases.push(stepIndex + ":" + phase),
      onJob: () => {},
      onRetain: () => {},
      onStepCommitted: async (stepIndex, result) => {
        calls.committed.push({ stepIndex, assetId: result.asset.id });
      },
    },
    reserve: async (options) => {
      calls.reserve.push(options);
      jobCounter += 1;
      const kind =
        options.framing === "full-body" ? "full" : options.framing === "three-quarter" ? "tq" : "head";
      const jobId = "job-" + kind + "-" + jobCounter;
      return {
        jobId,
        assetId: "asset-" + jobCounter,
        expectedRevision: 1,
        request: {
          connectionId: "image-1",
          name: "tavola-figure",
          appearance: "p",
          purpose: "avatar",
          promptOverrides: [{ id: "avatar:tavola-figure", prompt: "prompt-" + jobId }],
        },
        expectedPrompt: "prompt-" + jobId,
        heartbeatAfterMs: 30_000,
        expiresAt: new Date(0).toISOString(),
      };
    },
  };
}

test("two-image orchestration reserves head then full body with the committed head reference, one in flight", async () => {
  const h = paintHarness();
  const result = await runPersonPainting({ mode: "two", reserve: h.reserve, deps: h.deps });
  assert.equal(result.status, "completed");
  // Exact sequence: legacy head reserve (no framing), then full-body reserve
  // naming the committed head asset id.
  assert.deepEqual(h.calls.reserve, [
    { framing: null, referenceAssetId: null },
    { framing: "full-body", referenceAssetId: "asset-1" },
  ]);
  assert.deepEqual(h.calls.generate, ["job-head-1", "job-full-2"]);
  assert.deepEqual(h.calls.committed, [
    { stepIndex: 0, assetId: "asset-1" },
    { stepIndex: 1, assetId: "asset-2" },
  ]);
  assert.equal(h.maxActive(), 1, "only one generation in flight across the sequence");
  // Heartbeat immediately before every paid request.
  assert.deepEqual(h.calls.heartbeat, ["job-head-1", "job-full-2"]);
  assert.equal(result.summary.headAssetId, "asset-1");
});

test("one-image orchestration reserves a single three-quarter figure", async () => {
  const h = paintHarness();
  const result = await runPersonPainting({ mode: "one", reserve: h.reserve, deps: h.deps });
  assert.equal(result.status, "completed");
  assert.deepEqual(h.calls.reserve, [{ framing: "three-quarter", referenceAssetId: null }]);
  assert.deepEqual(h.calls.generate, ["job-tq-1"]);
  assert.equal(h.calls.committed.length, 1);
  // Reserve options per step: a head portrait carries no framing; a full-body
  // step always names the committed head asset.
  assert.deepEqual(
    reserveOptionsForStep(
      {
        kind: "portrait",
        width: HEAD_PORTRAIT_DIMENSIONS.width,
        height: HEAD_PORTRAIT_DIMENSIONS.height,
        reference: "owner",
      },
      null,
    ),
    {
      framing: null,
      referenceAssetId: null,
    },
  );
  assert.deepEqual(
    reserveOptionsForStep(
      { kind: "figure", framing: "full-body", width: 768, height: 1344, reference: "committed-head" },
      "asset-9",
    ),
    { framing: "full-body", referenceAssetId: "asset-9" },
  );
});

test("the shared runner drives a single place step with no framing or reference", async () => {
  const h = paintHarness();
  const result = await runPaintPlan({ plan: PLACE_PAINT_PLAN, reserve: h.reserve, deps: h.deps });
  assert.equal(result.status, "completed");
  // One scene request: no framing, no reference, heartbeat immediately before
  // the paid request, exactly one generation and one commit.
  assert.deepEqual(h.calls.reserve, [{ framing: null, referenceAssetId: null }]);
  assert.deepEqual(h.calls.heartbeat, ["job-head-1"]);
  assert.deepEqual(h.calls.generate, ["job-head-1"]);
  assert.equal(h.calls.committed.length, 1);
  assert.equal(h.maxActive(), 1);
  assert.equal(result.summary.headAssetId, null, "a place step never commits a head asset");
  // A place step reserves no framing and never names a reference asset.
  assert.deepEqual(reserveOptionsForStep({ kind: "place" }, "asset-9"), {
    framing: null,
    referenceAssetId: null,
  });
  // A manual retry re-drives the same reservation without a new reserve.
  const retry = paintHarness();
  const firstJob = await retry.reserve({ framing: null, referenceAssetId: null });
  const retried = await runPaintPlan({
    plan: PLACE_PAINT_PLAN,
    firstJob,
    reserve: retry.reserve,
    deps: retry.deps,
  });
  assert.equal(retried.status, "completed");
  assert.deepEqual(retry.calls.generate, [firstJob.jobId], "the retry reuses the existing reservation");
});

test("review gating holds generation until confirmation, for each step", async () => {
  const h = paintHarness({ reviewBeforeSend: true });
  let releaseFirst;
  const gate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const origConfirm = h.deps.confirmReview;
  let reviewCount = 0;
  h.deps.confirmReview = async (job, prompt, negativePrompt) => {
    reviewCount += 1;
    if (reviewCount === 1) await gate;
    return origConfirm(job, prompt, negativePrompt);
  };
  const pending = runPersonPainting({ mode: "two", reserve: h.reserve, deps: h.deps });
  // Let the run reach the first review gate and wait there.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls.generate, [], "no generation before the required confirmation");
  assert.equal(h.calls.review.length, 0, "the gate itself has not confirmed yet");
  releaseFirst();
  const result = await pending;
  assert.equal(result.status, "completed");
  assert.equal(h.calls.review.length, 2, "each paid step gates on its own confirmation");
  assert.deepEqual(h.calls.generate, ["job-head-1", "job-full-2"]);

  // A declined review stops the run with no paid call.
  const declined = paintHarness({ reviewBeforeSend: true, declineReview: true });
  const stopped = await runPersonPainting({ mode: "one", reserve: declined.reserve, deps: declined.deps });
  assert.equal(stopped.status, "step-failed");
  assert.equal(stopped.outcome.status, "review-declined");
  assert.deepEqual(declined.calls.generate, []);
});

test("full-body generation failure keeps the committed head with no automatic retry", async () => {
  const h = paintHarness({ generateFailsAt: 2 });
  const result = await runPersonPainting({ mode: "two", reserve: h.reserve, deps: h.deps });
  assert.equal(result.status, "step-failed");
  assert.equal(result.stepIndex, 1);
  assert.equal(result.outcome.status, "generation-error");
  // The head committed and is kept; exactly one generate call per step, no retry.
  assert.deepEqual(h.calls.committed, [{ stepIndex: 0, assetId: "asset-1" }]);
  assert.equal(result.summary.headAssetId, "asset-1");
  assert.deepEqual(h.calls.generate, ["job-head-1", "job-full-2"]);
  assert.equal(h.calls.reserve.length, 2, "no automatic re-reserve after the failure");

  // The partial-failure display names the kept head and the full-body-only
  // retry, and never claims existing art is unchanged.
  const display = personPaintErrorDisplay({
    isFullBodyStep: true,
    headCommitted: true,
    hasRemainingSteps: false,
    failure: "generation",
    cause: new Error("generation failed"),
  });
  assert.ok(display.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(!display.message.includes("Existing art is unchanged"));
  assert.equal(display.retryLabel, "Paint the full body");
  // A head-step generation failure with no usable cause keeps the exact
  // legacy fallback copy.
  const headOnly = personPaintErrorDisplay({
    isFullBodyStep: false,
    headCommitted: false,
    hasRemainingSteps: true,
    failure: "generation",
    cause: null,
  });
  assert.equal(
    headOnly.message,
    "The image request failed. Existing art is unchanged and no automatic retry was made.",
  );
  // Full-body preview and reservation failures also open with the binding
  // sentences and never claim existing art is unchanged.
  for (const failure of ["preview", "reservation"]) {
    const d = personPaintErrorDisplay({
      isFullBodyStep: true,
      headCommitted: true,
      hasRemainingSteps: false,
      failure,
      cause: null,
    });
    assert.ok(d.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY), failure);
    assert.ok(!d.message.includes("Existing art is unchanged"), failure);
    assert.equal(d.retryLabel, "Paint the full body", failure);
  }
  // A full-body commit failure keeps the same-bytes recovery action.
  const commitDisplay = personPaintErrorDisplay({
    isFullBodyStep: true,
    headCommitted: true,
    hasRemainingSteps: false,
    failure: "commit",
    cause: null,
  });
  assert.ok(commitDisplay.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.equal(commitDisplay.retryLabel, "Commit the saved image");

  // Manual retry of the full body only: the failed job is re-driven, no head
  // reserve, no head repaint.
  const retry = paintHarness();
  const failedJob = {
    jobId: "job-full-2",
    assetId: "asset-2",
    expectedRevision: 1,
    request: {
      connectionId: "image-1",
      name: "tavola-figure",
      appearance: "p",
      purpose: "avatar",
      promptOverrides: [{ id: "avatar:tavola-figure", prompt: "prompt-full" }],
    },
    expectedPrompt: "prompt-full",
    heartbeatAfterMs: 30_000,
    expiresAt: new Date(0).toISOString(),
  };
  const retried = await runPersonPainting({
    mode: "two",
    startStepIndex: 1,
    headAssetId: "asset-1",
    firstJob: failedJob,
    reserve: retry.reserve,
    deps: retry.deps,
  });
  assert.equal(retried.status, "completed");
  assert.deepEqual(retry.calls.reserve, [], "the retry reuses the existing full-body reservation");
  assert.deepEqual(retry.calls.generate, ["job-full-2"], "only the full body is generated again");
  assert.deepEqual(retry.calls.committed, [{ stepIndex: 1, assetId: "asset-2" }]);
});

test("head generation failure saves nothing and a commit conflict recovers the same bytes", async () => {
  // Head generation failure: no commit, no full-body reserve.
  const h = paintHarness({ generateFailsAt: 1 });
  const failed = await runPersonPainting({ mode: "two", reserve: h.reserve, deps: h.deps });
  assert.equal(failed.status, "step-failed");
  assert.equal(failed.stepIndex, 0);
  assert.deepEqual(h.calls.committed, []);
  assert.equal(h.calls.reserve.length, 1, "the full body is never reserved after a head failure");
  assert.equal(failed.summary.headAssetId, null);

  // Commit same-bytes recovery: a CAS conflict refreshes and re-commits the
  // same job and bytes, then the sequence continues to the full body.
  const recovering = paintHarness({ commitConflictsOnce: true });
  const baseCommit = recovering.deps.commit;
  let refreshes = 0;
  recovering.deps.commit = (job, image) =>
    commitReservedPaintingWithRecovery(job, image, {
      isCurrent: () => true,
      commit: (revision) => baseCommit(job, image, revision),
      refresh: async () => {
        refreshes += 1;
        return 9;
      },
    });
  const result = await runPersonPainting({ mode: "two", reserve: recovering.reserve, deps: recovering.deps });
  assert.equal(result.status, "completed");
  assert.equal(refreshes, 1, "one refresh for the conflicted head commit");
  assert.deepEqual(
    recovering.calls.commit.map((entry) => entry.image),
    [
      "data:image/png;base64,job-head-1",
      "data:image/png;base64,job-head-1",
      "data:image/png;base64,job-full-2",
    ],
    "the same bytes are re-committed, never a new image request",
  );
  assert.equal(recovering.calls.generate.length, 2, "no extra generation for the recovery");
});

test("a replaced job never retains bytes, commits, or fires current-step callbacks", async () => {
  const h = paintHarness();
  let currentJobId = null;
  h.deps.isCurrent = (job) => currentJobId === job.jobId;
  h.deps.onJob = (job) => {
    currentJobId = job.jobId;
  };
  const retained = [];
  h.deps.onRetain = (image) => retained.push(image);
  let releaseGenerate;
  const gate = new Promise((resolve) => {
    releaseGenerate = resolve;
  });
  let markEntered;
  const entered = new Promise((resolve) => {
    markEntered = resolve;
  });
  const origGenerate = h.deps.generate;
  h.deps.generate = async (job) => {
    markEntered();
    await gate;
    return origGenerate(job);
  };
  const pending = runPersonPainting({ mode: "one", reserve: h.reserve, deps: h.deps });
  await entered;
  // Job B replaces job A while A's paid generation is still in flight.
  currentJobId = "job-B";
  releaseGenerate();
  const result = await pending;
  assert.equal(result.status, "stale");
  assert.deepEqual(retained, [], "the late generation retains no bytes");
  assert.deepEqual(h.calls.commit, [], "the late generation commits nothing");
  assert.deepEqual(h.calls.committed, [], "no current-step callback fires for the replaced job");
});

test("a head commit followed by a refresh failure keeps the head and never repaints it", async () => {
  const h = paintHarness();
  h.deps.onStepCommitted = async (stepIndex, result) => {
    h.calls.committed.push({ stepIndex, assetId: result.asset.id });
    if (stepIndex === 0) throw new Error("refresh failed");
  };
  const result = await runPersonPainting({ mode: "two", reserve: h.reserve, deps: h.deps });
  assert.equal(result.status, "step-failed");
  assert.equal(result.outcome.status, "step-callback-error");
  assert.equal(result.summary.headAssetId, "asset-1", "the committed head id survives the callback failure");
  assert.deepEqual(
    h.calls.reserve,
    [{ framing: null, referenceAssetId: null }],
    "no full-body reserve after the failure",
  );
  assert.deepEqual(h.calls.generate, ["job-head-1"], "no duplicate paid head request");
  assert.equal(h.calls.commit.length, 1, "exactly one commit");
});

test("the Portraits setting read fails closed and a retry loads the player's actual mode", async () => {
  const states = [];
  await readPortraitMode(
    async () => {
      throw new Error("settings unavailable");
    },
    () => true,
    (gate) => states.push(gate),
  );
  assert.deepEqual(
    states.map((s) => s.status),
    ["loading", "error"],
  );
  const failed = states[1];
  assert.ok(failed.message.startsWith(PORTRAIT_MODE_READ_ERROR_COPY));
  assert.ok(failed.message.includes("settings unavailable"));
  assert.ok(failed.message.length <= 500, "the error is bounded");
  assert.equal(personPaintStartAllowed(failed, "image-1"), false, "person Paint stays unavailable");
  assert.equal(personPaintCostCopy(failed), null, "no cost is displayed as though confirmed");

  // Retry: the read succeeds and the player's Two images mode loads.
  const retryStates = [];
  await readPortraitMode(
    async () => ({ settings: { portraits: "two" } }),
    () => true,
    (gate) => retryStates.push(gate),
  );
  const ready = retryStates[retryStates.length - 1];
  assert.deepEqual(ready, { status: "ready", mode: "two" });
  assert.equal(personPaintStartAllowed(ready, "image-1"), true);
  assert.equal(personPaintCostCopy(ready), ART_REQUEST_COST_COPY_TWO);
  assert.equal(personPaintCostCopy({ status: "ready", mode: "one" }), ART_REQUEST_COST_COPY);
  assert.equal(personPaintStartAllowed({ status: "loading" }, "image-1"), false);

  // An invalid stored mode fails closed too.
  const invalidStates = [];
  await readPortraitMode(
    async () => ({ settings: { portraits: "three" } }),
    () => true,
    (gate) => invalidStates.push(gate),
  );
  assert.equal(invalidStates[invalidStates.length - 1].status, "error");

  // A stale read publishes nothing beyond the loading state.
  const staleStates = [];
  await readPortraitMode(
    async () => ({ settings: { portraits: "two" } }),
    () => false,
    (gate) => staleStates.push(gate),
  );
  assert.deepEqual(staleStates, [{ status: "loading" }]);
});

test("person paint error copy is bounded and keeps the binding sentences first", () => {
  const long = personPaintErrorDisplay({
    isFullBodyStep: true,
    headCommitted: true,
    hasRemainingSteps: false,
    failure: "generation",
    cause: new Error("x".repeat(1000)),
  });
  assert.ok(long.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(long.message.length <= 500, "the displayed message is bounded");
});

test("dialog wiring fails closed on the setting read and renders the selected error display", () => {
  const dialog = readFileSync(new URL("../src/client/art/paint-dialog.tsx", import.meta.url), "utf8");
  assert.ok(dialog.includes("personPaintStartAllowed(portraitGate, imageConnectionId)"));
  assert.ok(dialog.includes('data-testid="paint-settings-retry"'), "an explicit Retry for the settings read");
  assert.ok(
    dialog.includes("setError(display.message)"),
    "the displayed error is the selected display message",
  );
  assert.ok(dialog.includes("personPaintErrorDisplay("));
  assert.equal(dialog.includes("fullBodyRetryCopy"), false);
  assert.equal(dialog.includes('setPortraitMode("one")'), false, "no silent one-image fallback");
  // The head id is recorded before any inter-step refresh, and a refresh
  // failure is caught with an honest notice instead of becoming a commit failure.
  const headRecord = dialog.indexOf("headAssetIdRef.current = result.asset.id");
  const refreshNotice = dialog.indexOf(
    "The head portrait was saved, but the campaign view could not refresh.",
  );
  assert.ok(headRecord !== -1 && refreshNotice !== -1 && headRecord < refreshNotice);
});

test("SpeakerFace measures an already-complete cached image for its real-size crop", () => {
  const source = readFileSync(new URL("../src/client/art/portrait.tsx", import.meta.url), "utf8");
  const face = source.slice(source.indexOf("export function SpeakerFace"));
  assert.ok(face.includes("img.complete && img.naturalWidth > 0"));
  assert.ok(face.includes("noteNaturalSize(activeUrl, img.naturalWidth, img.naturalHeight)"));
});
