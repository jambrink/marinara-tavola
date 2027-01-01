import test from "node:test";
import assert from "node:assert/strict";

import {
  HEAD_PORTRAIT_DIMENSIONS,
  PERSON_BACKDROP_SENTENCE,
  REFERENCE_LIKENESS_SENTENCE,
  TAVOLA_PERSON_NEGATIVE_PROMPT,
  TAVOLA_SCENE_NEGATIVE_PROMPT,
  buildTavolaFigurePrompt,
  buildTavolaPortraitPrompt,
  buildTavolaScenePrompt,
  figureEngineRequest,
  personPaintPlan,
  portraitEngineRequest,
  sceneEngineRequest,
} from "../src/core/art-generation.ts";
import { FACE_CROP_HEAD_SHARE, faceCrop } from "../src/client/art/face-crop.ts";

const INPUT = {
  personName: "Maren Ost",
  role: "Harbor warden",
  appearance: "Grey coat, brass lantern, short beard.",
  premise: "A flooded river city.",
  tone: "hopeful mystery",
  artDirection: "Ink and watercolour.",
};

const FORBIDDEN_BACKGROUND_WORDING = [
  "quiet",
  "plain",
  "no props",
  "no held objects",
  "no furniture",
  "no scenery",
  "non-distracting",
  "unobtrusive",
];

test("portrait prompt: close-up head wording, single image, backdrop, no reference sentence without references", () => {
  const prompt = buildTavolaPortraitPrompt(INPUT);
  assert.ok(
    prompt.startsWith(
      "Paint one close-up head portrait of Maren Ost, one person shown once in a single image.\n",
    ),
  );
  assert.ok(
    prompt.includes(
      "The face fills the entire frame: crop close at the top of the head and at the chin, with only a hint of shoulders at the bottom edge.",
    ),
  );
  assert.ok(prompt.includes(PERSON_BACKDROP_SENTENCE));
  assert.ok(prompt.includes("No words, lettering, logos, captions, borders, or interface elements."));
  // No reference sentence and no removed background restrictions.
  assert.equal(prompt.includes(REFERENCE_LIKENESS_SENTENCE), false);
  assert.equal(prompt.includes("reference image"), false);
  for (const phrase of FORBIDDEN_BACKGROUND_WORDING) {
    assert.equal(prompt.includes(phrase), false, `portrait prompt must not include "${phrase}"`);
  }
});

test("portrait request: reference sentence exactly when the final request array is non-empty", () => {
  const without = portraitEngineRequest("image-1", INPUT);
  assert.equal(without.referenceImages, undefined);
  assert.equal(without.appearance.includes(REFERENCE_LIKENESS_SENTENCE), false);

  const withOne = portraitEngineRequest("image-1", INPUT, ["ref-a"]);
  assert.deepEqual(withOne.referenceImages, ["ref-a"]);
  assert.equal(withOne.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);

  // The sentence follows the final sliced array actually included on the request.
  const withFive = portraitEngineRequest("image-1", INPUT, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(withFive.referenceImages, ["a", "b", "c", "d"]);
  assert.equal(withFive.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);

  // The override prompt equals the appearance and carries the person negative prompt.
  assert.equal(withOne.promptOverrides[0].prompt, withOne.appearance);
  assert.equal(withOne.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(without.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
});

test("figure prompts: single-image openings, conditional reference sentence, full-body rules", () => {
  const threeQuarter = buildTavolaFigurePrompt(INPUT, "three-quarter");
  assert.ok(
    threeQuarter.startsWith(
      "Paint one three-quarter figure of Maren Ost, one person shown once in a single image.\n",
    ),
  );
  assert.equal(threeQuarter.includes(REFERENCE_LIKENESS_SENTENCE), false);

  const threeQuarterRef = buildTavolaFigurePrompt(INPUT, "three-quarter", ["ref-a"]);
  assert.equal(threeQuarterRef.includes(REFERENCE_LIKENESS_SENTENCE), true);

  const fullBody = buildTavolaFigurePrompt(INPUT, "full-body");
  assert.ok(
    fullBody.startsWith(
      "Paint one full-body figure of Maren Ost, one person shown once in a single image.\n",
    ),
  );
  assert.ok(
    fullBody.includes(
      "Show the whole person from head to feet exactly once: one standing figure facing the viewer, face fully visible and unobscured.",
    ),
  );
  assert.ok(fullBody.includes(PERSON_BACKDROP_SENTENCE));
  assert.ok(
    fullBody.includes(
      "No second person, no inset or smaller copy of the person, no extra views of the same person.",
    ),
  );
  // The reported bug: a full-body prompt without a sent reference must not claim one.
  assert.equal(fullBody.includes(REFERENCE_LIKENESS_SENTENCE), false);
  assert.equal(fullBody.includes("reference image"), false);
  for (const phrase of FORBIDDEN_BACKGROUND_WORDING) {
    assert.equal(fullBody.includes(phrase), false, `full-body prompt must not include "${phrase}"`);
  }

  const fullBodyRef = buildTavolaFigurePrompt(INPUT, "full-body", ["head-base64"]);
  assert.equal(fullBodyRef.includes(REFERENCE_LIKENESS_SENTENCE), true);
});

test("figure requests: negative prompt on both framings, reference sentence follows the sent array", () => {
  const threeQuarter = figureEngineRequest("image-1", INPUT, "three-quarter");
  assert.equal(threeQuarter.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(threeQuarter.referenceImages, undefined);
  assert.equal(threeQuarter.appearance.includes(REFERENCE_LIKENESS_SENTENCE), false);

  const threeQuarterRef = figureEngineRequest("image-1", INPUT, "three-quarter", ["ref-a", "ref-b"]);
  assert.deepEqual(threeQuarterRef.referenceImages, ["ref-a", "ref-b"]);
  assert.equal(threeQuarterRef.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);

  const fullBody = figureEngineRequest("image-1", INPUT, "full-body");
  assert.equal(fullBody.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(fullBody.referenceImages, undefined);
  assert.equal(fullBody.appearance.includes(REFERENCE_LIKENESS_SENTENCE), false);

  const fullBodyRef = figureEngineRequest("image-1", INPUT, "full-body", ["head-base64"]);
  assert.deepEqual(fullBodyRef.referenceImages, ["head-base64"]);
  assert.equal(fullBodyRef.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);
});

test("head portrait uses one shared 1024x1024 dimensions constant in request and paint plan", () => {
  assert.deepEqual(HEAD_PORTRAIT_DIMENSIONS, { width: 1024, height: 1024 });
  const request = portraitEngineRequest("image-1", INPUT);
  assert.deepEqual([request.width, request.height], [1024, 1024]);
  const headStep = personPaintPlan("two")[0];
  assert.equal(headStep.kind, "portrait");
  assert.deepEqual([headStep.width, headStep.height], [1024, 1024]);
  assert.deepEqual(
    [headStep.width, headStep.height],
    [HEAD_PORTRAIT_DIMENSIONS.width, HEAD_PORTRAIT_DIMENSIONS.height],
  );
  // Figure framings keep their existing dimensions.
  assert.deepEqual(personPaintPlan("one"), [
    { kind: "figure", framing: "three-quarter", width: 768, height: 1152, reference: "owner" },
  ]);
  assert.deepEqual(personPaintPlan("two")[1], {
    kind: "figure",
    framing: "full-body",
    width: 768,
    height: 1344,
    reference: "committed-head",
  });
});

test("scene prompt behavior is unchanged and keeps its own negative prompt", () => {
  const sceneInput = {
    premise: "A river city.",
    tone: "mystery",
    writingDirections: "Ink lines.",
    artDirection: "Watercolour.",
    location: "The Lantern Hall",
    firstPublicScenePassage: "Stone arch and brass lamps.",
  };
  const prompt = buildTavolaScenePrompt(sceneInput);
  assert.ok(prompt.startsWith("Paint one reusable environmental establishing image of exactly this place:"));
  assert.ok(prompt.includes("Depict no people"));
  const request = sceneEngineRequest("image-1", sceneInput);
  assert.equal(request.promptOverrides[0].negativePrompt, TAVOLA_SCENE_NEGATIVE_PROMPT);
  assert.equal(request.promptOverrides[0].negativePrompt === TAVOLA_PERSON_NEGATIVE_PROMPT, false);
  assert.deepEqual([request.width, request.height], [1024, 640]);
  assert.equal(prompt.includes(TAVOLA_PERSON_NEGATIVE_PROMPT), false);
});

test("existing top-38% face crop still computes from real natural dimensions", () => {
  assert.equal(FACE_CROP_HEAD_SHARE, 0.38);
  // Three-quarter figure: the top head band fills the box, centred, top-aligned.
  const figure = faceCrop(768, 1152, { width: 60, height: 60 });
  assert.ok(figure);
  assert.equal(figure.topPx, 0);
  assert.ok(figure.widthPx > 60, "crop scales past the box width");
  assert.ok(figure.heightPx > 60);
  assert.equal(figure.leftPx, (60 - figure.widthPx) / 2);
  // The scale comes from the real natural size: the head band share drives it.
  const expectedScale = Math.max(60 / (FACE_CROP_HEAD_SHARE * 1152), 60 / 768);
  assert.ok(Math.abs(figure.widthPx - 768 * expectedScale) < 1e-9);
  assert.ok(Math.abs(figure.heightPx - 1152 * expectedScale) < 1e-9);
  // A square 1024x1024 head still crops honestly from its real size.
  const head = faceCrop(1024, 1024, { width: 60, height: 60 });
  assert.ok(head);
  assert.equal(head.topPx, 0);
  assert.ok(Math.abs(head.widthPx - head.heightPx) < 1e-9, "square source stays square");
  assert.equal(head.leftPx, (60 - head.widthPx) / 2);
  // Unusable inputs keep the plain cover fit.
  assert.equal(faceCrop(0, 1152, { width: 60, height: 60 }), null);
  assert.equal(faceCrop(768, 1152, { width: 0, height: 60 }), null);
});
