import test from "node:test";
import assert from "node:assert/strict";

import {
  HEAD_PORTRAIT_DIMENSIONS,
  PERSON_BACKDROP_SENTENCE,
  REFERENCE_LIKENESS_SENTENCE,
  TAVOLA_PERSON_NEGATIVE_PROMPT,
  TAVOLA_SCENE_NEGATIVE_PROMPT,
  THREE_QUARTER_COMPOSITION_SENTENCES,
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
const PORTRAIT_OPEN =
  "Paint one close-up head portrait of Maren Ost, one person shown once in a single image.\n";
const TQ_OPEN = "Paint one three-quarter figure of Maren Ost, one person shown once in a single image.\n";
const FB_OPEN = "Paint one full-body figure of Maren Ost, one person shown once in a single image.\n";
const HEAD_CROP =
  "The face fills the entire frame: crop close at the top of the head and at the chin, with only a hint of shoulders at the bottom edge.";
const FULL_BODY_FRAME =
  "Show the whole person from head to feet exactly once: one standing figure facing the viewer, face fully visible and unobscured.";
const NO_SECOND_PERSON =
  "No second person, no inset or smaller copy of the person, no extra views of the same person.";
const NO_TEXT = "No words, lettering, logos, captions, borders, or interface elements.";

test("portrait prompt: close-up head wording, single image, backdrop, no reference sentence without references", () => {
  const prompt = buildTavolaPortraitPrompt(INPUT);
  assert.ok(prompt.startsWith(PORTRAIT_OPEN));
  assert.ok(prompt.includes(HEAD_CROP));
  assert.ok(prompt.includes(PERSON_BACKDROP_SENTENCE));
  assert.ok(prompt.includes(NO_TEXT));
  assert.equal(prompt.includes(REFERENCE_LIKENESS_SENTENCE), false);
  assert.equal(prompt.includes("reference image"), false);
  for (const phrase of FORBIDDEN_BACKGROUND_WORDING) assert.equal(prompt.includes(phrase), false, phrase);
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
  assert.equal(withOne.promptOverrides[0].prompt, withOne.appearance);
  assert.equal(withOne.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(without.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
});

test("figure prompts and requests: composition, backdrop order, conditional reference sentence, negative prompt", () => {
  const threeQuarter = buildTavolaFigurePrompt(INPUT, "three-quarter");
  assert.ok(threeQuarter.startsWith(TQ_OPEN));
  assert.equal(threeQuarter.includes(REFERENCE_LIKENESS_SENTENCE), false);
  assert.equal(threeQuarter.includes("reference image"), false);
  assert.ok(threeQuarter.includes(`${THREE_QUARTER_COMPOSITION_SENTENCES} ${PERSON_BACKDROP_SENTENCE}`));

  const threeQuarterRef = buildTavolaFigurePrompt(INPUT, "three-quarter", ["ref-a"]);
  assert.equal(threeQuarterRef.includes(REFERENCE_LIKENESS_SENTENCE), true);
  assert.ok(threeQuarterRef.includes(`${PERSON_BACKDROP_SENTENCE} ${REFERENCE_LIKENESS_SENTENCE}`));

  const fullBody = buildTavolaFigurePrompt(INPUT, "full-body");
  assert.ok(fullBody.startsWith(FB_OPEN));
  assert.ok(fullBody.includes(FULL_BODY_FRAME));
  assert.ok(fullBody.includes(PERSON_BACKDROP_SENTENCE));
  assert.ok(fullBody.includes(NO_SECOND_PERSON));
  assert.equal(fullBody.includes(REFERENCE_LIKENESS_SENTENCE), false);
  assert.equal(fullBody.includes("reference image"), false);
  for (const text of [threeQuarter, threeQuarterRef, fullBody]) {
    for (const phrase of FORBIDDEN_BACKGROUND_WORDING) assert.equal(text.includes(phrase), false, phrase);
  }
  assert.equal(
    buildTavolaFigurePrompt(INPUT, "full-body", ["head-base64"]).includes(REFERENCE_LIKENESS_SENTENCE),
    true,
  );

  // Requests carry the negative prompt, sliced references, and the same final prompt.
  const tqReq = figureEngineRequest("image-1", INPUT, "three-quarter");
  assert.equal(tqReq.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(tqReq.promptOverrides[0].prompt, tqReq.appearance);
  assert.equal(tqReq.referenceImages, undefined);
  assert.equal(tqReq.appearance.includes(REFERENCE_LIKENESS_SENTENCE), false);
  const tqTwo = figureEngineRequest("image-1", INPUT, "three-quarter", ["ref-a", "ref-b"]);
  assert.deepEqual(tqTwo.referenceImages, ["ref-a", "ref-b"]);
  assert.equal(tqTwo.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);

  const fbReq = figureEngineRequest("image-1", INPUT, "full-body");
  assert.equal(fbReq.promptOverrides[0].negativePrompt, TAVOLA_PERSON_NEGATIVE_PROMPT);
  assert.equal(fbReq.referenceImages, undefined);
  assert.equal(fbReq.appearance.includes(REFERENCE_LIKENESS_SENTENCE), false);
  const fbReqRef = figureEngineRequest("image-1", INPUT, "full-body", ["head-base64"]);
  assert.deepEqual(fbReqRef.referenceImages, ["head-base64"]);
  assert.equal(fbReqRef.appearance.includes(REFERENCE_LIKENESS_SENTENCE), true);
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
  const tqStep = { kind: "figure", framing: "three-quarter", width: 768, height: 1152, reference: "owner" };
  const fbStep = {
    kind: "figure",
    framing: "full-body",
    width: 768,
    height: 1344,
    reference: "committed-head",
  };
  assert.deepEqual(personPaintPlan("one"), [tqStep]);
  assert.deepEqual(personPaintPlan("two")[1], fbStep);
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
  const figure = faceCrop(768, 1152, { width: 60, height: 60 });
  assert.ok(figure);
  assert.equal(figure.topPx, 0);
  assert.ok(figure.widthPx > 60, "crop scales past the box width");
  assert.ok(figure.heightPx > 60);
  assert.equal(figure.leftPx, (60 - figure.widthPx) / 2);
  const expectedScale = Math.max(60 / (FACE_CROP_HEAD_SHARE * 1152), 60 / 768);
  assert.ok(Math.abs(figure.widthPx - 768 * expectedScale) < 1e-9);
  assert.ok(Math.abs(figure.heightPx - 1152 * expectedScale) < 1e-9);
  const head = faceCrop(1024, 1024, { width: 60, height: 60 });
  assert.ok(head);
  assert.equal(head.topPx, 0);
  assert.ok(Math.abs(head.widthPx - head.heightPx) < 1e-9, "square source stays square");
  assert.equal(head.leftPx, (60 - head.widthPx) / 2);
  assert.equal(faceCrop(0, 1152, { width: 60, height: 60 }), null);
  assert.equal(faceCrop(768, 1152, { width: 0, height: 60 }), null);
});
