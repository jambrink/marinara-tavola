import { truncateCodePoints } from "./canonical.ts";
import {
  ART_AUTO_REQUEST_COST_COPY_TWO,
  ART_REQUEST_COST_COPY,
  ART_REQUEST_COST_COPY_TWO,
  type ArtFraming,
} from "./art.ts";
import type { TavolaPortraitMode } from "./settings.ts";

// Tavola-owned image request and prompt construction. No Engine prompt text is
// read or reused here. Public campaign setup and the viewed public Turn are the
// only text inputs.

export const TAVOLA_SCENE_NAME = "tavola-scene";
export const TAVOLA_SCENE_OVERRIDE_ID = "background:tavola-scene";
export const TAVOLA_PORTRAIT_NAME = "tavola-portrait";
export const TAVOLA_PORTRAIT_OVERRIDE_ID = "avatar:tavola-portrait";
export const TAVOLA_FIGURE_NAME = "tavola-figure";
export const TAVOLA_FIGURE_OVERRIDE_ID = "avatar:tavola-figure";
export const TAVOLA_SCENE_NEGATIVE_PROMPT =
  "people, figures, faces, portraits, characters, text, captions, letters, words, logos, signs, signage";
// Negative prompt shared by the portrait and figure overrides. Single-image
// wording alone does not reliably stop multi-view sheets or a second person,
// so the override refuses them explicitly.
export const TAVOLA_PERSON_NEGATIVE_PROMPT =
  "character sheet, reference sheet, multiple views, turnaround, inset, collage, split panel, second person, text";
export const COMPATIBLE_IMAGE_ENGINE_MESSAGE =
  "Painting needs a compatible Engine that applies Tavola's image prompt. No new painting was saved and existing art is unchanged.";

// Head portrait request dimensions. One shared constant feeds both the
// portrait Engine request and the two-image paint plan head step, so a later
// size change edits one place. Square and tight so the face fills the frame.
export const HEAD_PORTRAIT_DIMENSIONS: Readonly<{ width: number; height: number }> = Object.freeze({
  width: 1024,
  height: 1024,
});

// --- Changeable person-art wording ---------------------------------------
// Every person-prompt sentence is a named constant, so a later wording round
// edits one place instead of scattering literals through the builders.

/** Opening wording shared by every person prompt: one person, shown once. */
export const PERSON_SINGLE_IMAGE_WORDING = "one person shown once in a single image";

export const HEAD_PORTRAIT_FRAMING_SENTENCE =
  "The face fills the entire frame: crop close at the top of the head and at the chin, with only a hint of shoulders at the bottom edge.";

export const PERSON_BACKDROP_SENTENCE = "Backdrop that suits the setting, narrow depth of field.";

export const FULL_BODY_COMPOSITION_SENTENCE =
  "Show the whole person from head to feet exactly once: one standing figure facing the viewer, face fully visible and unobscured.";

export const FULL_BODY_SINGLE_PERSON_SENTENCE =
  "No second person, no inset or smaller copy of the person, no extra views of the same person.";

export const THREE_QUARTER_COMPOSITION_SENTENCES =
  "Use a three-quarter composition that shows the person from the head to about the knees. " +
  "Place the head near the top of the image, centred horizontally, with the face fully visible and unobscured.";

/** Likeness sentence emitted only when a reference image is actually sent. */
export const REFERENCE_LIKENESS_SENTENCE =
  "A reference image of the same person is attached; keep the face and hair consistent with it.";

export const PERSON_NO_TEXT_SENTENCE =
  "No words, lettering, logos, captions, borders, or interface elements.";

export interface TavolaImagePromptOverride {
  id: string;
  prompt: string;
  negativePrompt?: string;
}

export interface TavolaImageRequest {
  connectionId: string;
  name: string;
  appearance: string;
  purpose: "avatar" | "background";
  referenceImages?: string[];
  promptOverrides?: TavolaImagePromptOverride[];
  width?: number;
  height?: number;
}

export interface ScenePromptInput {
  premise: string;
  tone: string;
  writingDirections: string;
  artDirection: string;
  location: string;
  firstPublicScenePassage: string;
}

export interface PortraitPromptInput {
  personName: string;
  role: string;
  appearance: string;
  premise: string;
  tone: string;
  artDirection: string;
}

function promptText(value: unknown, maximum: number): string {
  if (typeof value !== "string") return "";
  const collapsed = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  return truncateCodePoints(collapsed, maximum).trimEnd();
}

function optionalLine(label: string, value: string): string {
  return value ? `${label}: ${value}\n` : "";
}

function withoutQuotedSpeech(value: string): string {
  let output = "";
  let closing: string | null = null;
  for (const char of value) {
    if (closing === null) {
      if (char === '"') closing = '"';
      else if (char === "“") closing = "”";
      else output += char;
      continue;
    }
    if (char === closing) {
      closing = null;
      output += " ";
    }
  }
  return output;
}

export function firstPublicScenePassage(prose: unknown): string {
  if (typeof prose !== "string") return "";
  const first = prose.split(/\n\s*\n/u)[0] ?? "";
  return promptText(withoutQuotedSpeech(first), 700);
}

// One time-independent, people-free place painting. The final instruction makes
// the bounded public passage a source of fixed place details only, never a
// request to depict its speakers, actions, weather, or hour.
export function buildTavolaScenePrompt(input: ScenePromptInput): string {
  const location = promptText(input.location, 200);
  const premise = promptText(input.premise, 500);
  const tone = promptText(input.tone, 160);
  const directions = promptText(input.writingDirections, 400);
  const artDirection = promptText(input.artDirection, 600);
  const passage = promptText(input.firstPublicScenePassage, 700);
  return (
    `Paint one reusable environmental establishing image of exactly this place: ${location || "Unnamed place"}.\n` +
    optionalLine("Public setting", premise) +
    optionalLine("Public tone", tone) +
    optionalLine("Public visual direction", directions) +
    optionalLine("Art direction", artDirection) +
    optionalLine("Fixed-place reference from the first public scene passage", passage) +
    "Show only durable geography, architecture, furnishings, materials, and spatial relationships supported by the exact place and reference. " +
    "Use the reference for fixed place details only. Depict no people, animals, gestures, events, or transient action. " +
    "Depict no words, lettering, logos, signs, captions, borders, or interface elements. " +
    "Do not choose weather, a season, a sun position, or a definite hour. " +
    "Use diffuse, temporally ambiguous illumination that remains plausible after morning, afternoon, evening, or night colour grading. " +
    "Keep the composition stable and reusable on later visits."
  );
}

// Tight close-up head portrait. The reference sentence appears only when the
// final request actually carries reference images; the written appearance is
// complete without them.
export function buildTavolaPortraitPrompt(
  input: PortraitPromptInput,
  referenceImages: readonly string[] = [],
): string {
  const name = promptText(input.personName, 120) || "the person";
  const role = promptText(input.role, 180);
  const appearance = promptText(input.appearance, 800);
  const premise = promptText(input.premise, 350);
  const tone = promptText(input.tone, 160);
  const artDirection = promptText(input.artDirection, 600);
  const sentences = [HEAD_PORTRAIT_FRAMING_SENTENCE, PERSON_BACKDROP_SENTENCE];
  if (referenceImages.length > 0) sentences.push(REFERENCE_LIKENESS_SENTENCE);
  sentences.push(PERSON_NO_TEXT_SENTENCE);
  return (
    `Paint one close-up head portrait of ${name}, ${PERSON_SINGLE_IMAGE_WORDING}.\n` +
    optionalLine("Public role", role) +
    optionalLine("Public appearance", appearance) +
    optionalLine("Public setting", premise) +
    optionalLine("Public tone", tone) +
    optionalLine("Art direction", artDirection) +
    sentences.join(" ")
  );
}

export function sceneEngineRequest(
  connectionId: string,
  input: ScenePromptInput,
  referenceImages: readonly string[] = [],
): TavolaImageRequest {
  const prompt = buildTavolaScenePrompt(input);
  return {
    connectionId,
    name: TAVOLA_SCENE_NAME,
    appearance: prompt,
    purpose: "background",
    ...(referenceImages.length > 0 ? { referenceImages: referenceImages.slice(0, 4) } : {}),
    promptOverrides: [{ id: TAVOLA_SCENE_OVERRIDE_ID, prompt, negativePrompt: TAVOLA_SCENE_NEGATIVE_PROMPT }],
    width: 1024,
    height: 640,
  };
}

export function portraitEngineRequest(
  connectionId: string,
  input: PortraitPromptInput,
  referenceImages: readonly string[] = [],
): TavolaImageRequest {
  // The prompt reads the final reference array actually included on the
  // request, so a reference sentence never claims an image that was not sent.
  const references = referenceImages.slice(0, 4);
  const prompt = buildTavolaPortraitPrompt(input, references);
  return {
    connectionId,
    name: TAVOLA_PORTRAIT_NAME,
    appearance: prompt,
    purpose: "avatar",
    ...(references.length > 0 ? { referenceImages: references } : {}),
    promptOverrides: [
      {
        id: TAVOLA_PORTRAIT_OVERRIDE_ID,
        prompt,
        negativePrompt: TAVOLA_PERSON_NEGATIVE_PROMPT,
      },
    ],
    width: HEAD_PORTRAIT_DIMENSIONS.width,
    height: HEAD_PORTRAIT_DIMENSIONS.height,
  };
}

// Request dimensions per figure framing. The three-quarter frame keeps the head
// near the top so the client face crop (computed from the image's real size)
// finds it; the full-body frame carries the whole figure for the lightbox.
export const FIGURE_REQUEST_DIMENSIONS: Readonly<Record<ArtFraming, { width: number; height: number }>> =
  Object.freeze({
    "three-quarter": { width: 768, height: 1152 },
    "full-body": { width: 768, height: 1344 },
  });

export function buildTavolaFigurePrompt(
  input: PortraitPromptInput,
  framing: ArtFraming,
  referenceImages: readonly string[] = [],
): string {
  const name = promptText(input.personName, 120) || "the person";
  const role = promptText(input.role, 180);
  const appearance = promptText(input.appearance, 800);
  const premise = promptText(input.premise, 350);
  const tone = promptText(input.tone, 160);
  const artDirection = promptText(input.artDirection, 600);
  const opening =
    framing === "full-body"
      ? `Paint one full-body figure of ${name}, ${PERSON_SINGLE_IMAGE_WORDING}.\n`
      : `Paint one three-quarter figure of ${name}, ${PERSON_SINGLE_IMAGE_WORDING}.\n`;
  const sentences =
    framing === "full-body"
      ? [FULL_BODY_COMPOSITION_SENTENCE, PERSON_BACKDROP_SENTENCE, FULL_BODY_SINGLE_PERSON_SENTENCE]
      : [THREE_QUARTER_COMPOSITION_SENTENCES, PERSON_BACKDROP_SENTENCE];
  if (referenceImages.length > 0) sentences.push(REFERENCE_LIKENESS_SENTENCE);
  sentences.push(PERSON_NO_TEXT_SENTENCE);
  return (
    opening +
    optionalLine("Public role", role) +
    optionalLine("Public appearance", appearance) +
    optionalLine("Public setting", premise) +
    optionalLine("Public tone", tone) +
    optionalLine("Art direction", artDirection) +
    sentences.join(" ")
  );
}

export function figureEngineRequest(
  connectionId: string,
  input: PortraitPromptInput,
  framing: ArtFraming,
  referenceImages: readonly string[] = [],
): TavolaImageRequest {
  // The prompt reads the final reference array actually included on the
  // request, so a reference sentence never claims an image that was not sent.
  const references = referenceImages.slice(0, 4);
  const prompt = buildTavolaFigurePrompt(input, framing, references);
  const dimensions = FIGURE_REQUEST_DIMENSIONS[framing];
  return {
    connectionId,
    name: TAVOLA_FIGURE_NAME,
    appearance: prompt,
    purpose: "avatar",
    ...(references.length > 0 ? { referenceImages: references } : {}),
    promptOverrides: [
      {
        id: TAVOLA_FIGURE_OVERRIDE_ID,
        prompt,
        negativePrompt: TAVOLA_PERSON_NEGATIVE_PROMPT,
      },
    ],
    width: dimensions.width,
    height: dimensions.height,
  };
}

// One step of a person painting under the Tavola Portraits setting
// (core/settings.ts). "one" paints a single three-quarter figure whose crop
// serves as the face; "two" paints a close-up head portrait first, then a
// full-body figure that references the committed head asset.
export type PersonPaintStep =
  | { kind: "portrait"; width: number; height: number; reference: "owner" }
  | {
      kind: "figure";
      framing: ArtFraming;
      width: number;
      height: number;
      reference: "owner" | "committed-head";
    };

export function personPaintPlan(mode: TavolaPortraitMode): PersonPaintStep[] {
  if (mode === "two") {
    return [
      {
        kind: "portrait",
        width: HEAD_PORTRAIT_DIMENSIONS.width,
        height: HEAD_PORTRAIT_DIMENSIONS.height,
        reference: "owner",
      },
      {
        kind: "figure",
        framing: "full-body",
        width: FIGURE_REQUEST_DIMENSIONS["full-body"].width,
        height: FIGURE_REQUEST_DIMENSIONS["full-body"].height,
        reference: "committed-head",
      },
    ];
  }
  return [
    {
      kind: "figure",
      framing: "three-quarter",
      width: FIGURE_REQUEST_DIMENSIONS["three-quarter"].width,
      height: FIGURE_REQUEST_DIMENSIONS["three-quarter"].height,
      reference: "owner",
    },
  ];
}

export function expectedTavolaPrompt(request: TavolaImageRequest): string {
  return request.promptOverrides?.[0]?.prompt ?? request.appearance;
}

// Exact cost disclosure for a person painting under the Tavola Portraits
// setting: one requested image in one-image mode, two in two-image mode.
export function artRequestCostCopy(mode: TavolaPortraitMode): string {
  return mode === "two" ? ART_REQUEST_COST_COPY_TWO : ART_REQUEST_COST_COPY;
}

// Exact cost disclosure for the automatic painting switch: the existing
// one-image copy, and the per-person two-image copy in two-image mode.
export function artAutoRequestCostCopy(mode: TavolaPortraitMode): string {
  return mode === "two" ? ART_AUTO_REQUEST_COST_COPY_TWO : ART_REQUEST_COST_COPY;
}
