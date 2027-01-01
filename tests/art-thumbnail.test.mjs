import test from "node:test";
import assert from "node:assert/strict";

import {
  ThumbnailCache,
  coverDrawnSize,
  thumbnailCacheKey,
  thumbnailStepPlan,
} from "../src/client/art/thumbnail-plan.ts";

test("thumbnail plan halves stepwise down to the display size at the device pixel ratio", () => {
  // 1024x1024 source shown at 60x60 CSS px on a 2x display: target 120x120.
  const retina = thumbnailStepPlan(1024, 1024, 60, 60, 2);
  assert.ok(retina);
  assert.deepEqual([retina.targetWidth, retina.targetHeight], [120, 120]);
  assert.deepEqual(
    retina.steps.map((step) => step.width),
    [512, 256, 128, 120],
  );
  assert.deepEqual(
    retina.steps.map((step) => step.height),
    [512, 256, 128, 120],
  );

  // The same source at 1x: target 60x60, one more halving step.
  const standard = thumbnailStepPlan(1024, 1024, 60, 60, 1);
  assert.ok(standard);
  assert.deepEqual([standard.targetWidth, standard.targetHeight], [60, 60]);
  assert.deepEqual(
    standard.steps.map((step) => step.width),
    [512, 256, 128, 64, 60],
  );

  // A non-square source keeps its aspect through the halving steps.
  const tall = thumbnailStepPlan(768, 1344, 60, 105, 1);
  assert.ok(tall);
  assert.deepEqual([tall.targetWidth, tall.targetHeight], [60, 105]);
  assert.deepEqual(tall.steps, [
    { width: 384, height: 672 },
    { width: 192, height: 336 },
    { width: 96, height: 168 },
    { width: 60, height: 105 },
  ]);
});

test("thumbnail plan returns null for no-upscale, below-floor sources, and unusable inputs", () => {
  // Never upscale: a source at or below the target in either dimension keeps
  // the plain path.
  assert.equal(thumbnailStepPlan(48, 48, 60, 60, 2), null);
  assert.equal(thumbnailStepPlan(40, 50, 112, 140, 1), null);
  assert.equal(thumbnailStepPlan(120, 120, 60, 60, 2), null);

  // Below the large-source floor the browser's single resample stays, even at
  // a large ratio: small sources are cheap to resample once.
  assert.equal(thumbnailStepPlan(96, 120, 48, 60, 1), null);
  assert.equal(thumbnailStepPlan(192, 192, 96, 96, 1), null);
  assert.equal(thumbnailStepPlan(240, 240, 120, 120, 1), null);
  assert.equal(thumbnailStepPlan(400, 400, 60, 60, 1), null);
  assert.equal(thumbnailStepPlan(511, 511, 60, 60, 1), null);

  // Unusable DPR, display size, or source size falls back to the plain path.
  assert.equal(thumbnailStepPlan(1024, 1024, 60, 60, 0), null);
  assert.equal(thumbnailStepPlan(1024, 1024, 60, 60, -1), null);
  assert.equal(thumbnailStepPlan(1024, 1024, 60, 60, Number.NaN), null);
  assert.equal(thumbnailStepPlan(1024, 1024, 60, 60, Number.POSITIVE_INFINITY), null);
  assert.equal(thumbnailStepPlan(1024, 1024, 0, 60, 1), null);
  assert.equal(thumbnailStepPlan(1024, 1024, 60, Number.NaN, 1), null);
  assert.equal(thumbnailStepPlan(0, 1024, 60, 60, 1), null);
  assert.equal(thumbnailStepPlan(Number.NaN, 1024, 60, 60, 1), null);
});

test("thumbnail plan engages one halving plus final, and a direct final below twice the target", () => {
  // One full halving that stays at or above the target, then the exact target.
  const oneHalving = thumbnailStepPlan(768, 1152, 300, 450, 1);
  assert.ok(oneHalving);
  assert.deepEqual([oneHalving.targetWidth, oneHalving.targetHeight], [300, 450]);
  assert.deepEqual(oneHalving.steps, [
    { width: 384, height: 576 },
    { width: 300, height: 450 },
  ]);

  // A three-quarter figure face crop at 1x: 768x1152 source, drawn at
  // 245.5x368.4 CSS px. One halving stays above the 246x368 target.
  const cropStandard = thumbnailStepPlan(768, 1152, 245.5, 368.4, 1);
  assert.ok(cropStandard);
  assert.deepEqual([cropStandard.targetWidth, cropStandard.targetHeight], [246, 368]);
  assert.deepEqual(cropStandard.steps, [
    { width: 384, height: 576 },
    { width: 246, height: 368 },
  ]);

  // The same crop at 2x device pixel ratio: target 491x737 is above half the
  // source, so a direct final draw engages with no halving step.
  const cropRetina = thumbnailStepPlan(768, 1152, 245.5, 368.4, 2);
  assert.ok(cropRetina);
  assert.deepEqual([cropRetina.targetWidth, cropRetina.targetHeight], [491, 737]);
  assert.deepEqual(cropRetina.steps, [{ width: 491, height: 737 }]);

  // The large-source floor boundary: 511 stays plain, 512 engages.
  assert.equal(thumbnailStepPlan(511, 511, 60, 60, 1), null);
  const floor = thumbnailStepPlan(512, 512, 60, 60, 1);
  assert.ok(floor);
  assert.deepEqual(
    floor.steps.map((step) => step.width),
    [256, 128, 64, 60],
  );

  // A very large source still terminates: the step count is bounded.
  const huge = thumbnailStepPlan(8192, 8192, 32, 32, 1);
  assert.ok(huge);
  assert.ok(huge.steps.length <= 9, "bounded halving steps plus the final target");
  const last = huge.steps[huge.steps.length - 1];
  assert.deepEqual([last.width, last.height], [huge.targetWidth, huge.targetHeight]);
});

test("cover drawn size scales the source to cover the box, preserving aspect", () => {
  assert.deepEqual(coverDrawnSize(768, 1152, 60, 60), { width: 60, height: 90 });
  assert.deepEqual(coverDrawnSize(1024, 1024, 48, 60), { width: 60, height: 60 });
  const upscaled = coverDrawnSize(100, 200, 112, 140);
  assert.ok(upscaled);
  assert.ok(Math.abs(upscaled.width - 112) < 1e-9);
  assert.ok(Math.abs(upscaled.height - 224) < 1e-9);
  assert.equal(coverDrawnSize(0, 100, 60, 60), null);
  assert.equal(coverDrawnSize(100, 100, 0, 60), null);
  assert.equal(coverDrawnSize(100, 100, 60, Number.NaN), null);
});

test("thumbnail cache key separates source and display variant", () => {
  assert.equal(thumbnailCacheKey("/art/a.png", 120, 120), "/art/a.png|120x120");
  assert.equal(thumbnailCacheKey("/art/a.png", 60, 60) === thumbnailCacheKey("/art/a.png", 120, 120), false);
  assert.equal(
    thumbnailCacheKey("/art/a.png", 120, 120) === thumbnailCacheKey("/art/b.png", 120, 120),
    false,
  );
});

test("thumbnail cache is bounded, evicts the oldest entry, and refreshes reused keys", () => {
  const cache = new ThumbnailCache(2);
  assert.equal(cache.get("missing"), null);
  cache.set("a", "data:a");
  cache.set("b", "data:b");
  assert.equal(cache.size, 2);
  // Re-setting an existing key refreshes it instead of growing the cache.
  cache.set("a", "data:a2");
  assert.equal(cache.size, 2);
  assert.equal(cache.get("a"), "data:a2");
  // The third distinct key evicts the oldest (b), not the refreshed a.
  cache.set("c", "data:c");
  assert.equal(cache.size, 2);
  assert.equal(cache.get("b"), null);
  assert.equal(cache.get("a"), "data:a2");
  assert.equal(cache.get("c"), "data:c");

  // The cap is at least one entry.
  const tiny = new ThumbnailCache(0);
  tiny.set("x", "data:x");
  tiny.set("y", "data:y");
  assert.equal(tiny.size, 1);
  assert.equal(tiny.get("x"), null);
  assert.equal(tiny.get("y"), "data:y");
});
