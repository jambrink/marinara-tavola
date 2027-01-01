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

test("thumbnail plan returns null for tiny sources, small jumps, and unusable inputs", () => {
  // Never upscale: a source already at or below the target keeps the plain path.
  assert.equal(thumbnailStepPlan(48, 48, 60, 60, 2), null);
  assert.equal(thumbnailStepPlan(40, 50, 112, 140, 1), null);
  assert.equal(thumbnailStepPlan(120, 120, 60, 60, 2), null);

  // A single direct resample (below about 4x) stays with the browser: fewer
  // than two halving steps means no thumbnail.
  assert.equal(thumbnailStepPlan(96, 120, 48, 60, 1), null);
  assert.equal(thumbnailStepPlan(192, 192, 96, 96, 1), null);
  assert.equal(thumbnailStepPlan(240, 240, 120, 120, 1), null);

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

test("thumbnail plan engages at four times the target with exact halving steps", () => {
  const plan = thumbnailStepPlan(384, 384, 96, 96, 1);
  assert.ok(plan);
  assert.deepEqual(plan.steps, [
    { width: 192, height: 192 },
    { width: 96, height: 96 },
  ]);
  assert.deepEqual([plan.targetWidth, plan.targetHeight], [96, 96]);

  // A large source still terminates: the step count is bounded.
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
