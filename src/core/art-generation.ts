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
export const COMPATIBLE_IMAGE_ENGINE_MESSAGE =
  "Painting needs a compatible Engine that applies Tavola's image prompt. No new painting was saved and existing art is unchanged.";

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

export function buildTavolaPortraitPrompt(input: PortraitPromptInput): string {
  const name = promptText(input.personName, 120) || "the person";
  const role = promptText(input.role, 180);
  const appearance = promptText(input.appearance, 800);
  const premise = promptText(input.premise, 350);
  const tone = promptText(input.tone, 160);
  const artDirection = promptText(input.artDirection, 600);
  return (
    `Paint one portrait of ${name}.\n` +
    optionalLine("Public role", role) +
    optionalLine("Public appearance", appearance) +
    optionalLine("Public setting", premise) +
    optionalLine("Public tone", tone) +
    optionalLine("Art direction", artDirection) +
    "Use a clear head-and-shoulders composition with the face unobscured and a quiet, non-distracting background. " +
    "Any supplied reference images are optional likeness aids only; the written appearance is complete without them and likeness is not guaranteed. " +
    "Depict one person only, with no words, lettering, logos, captions, borders, or interface elements."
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
  const prompt = buildTavolaPortraitPrompt(input);
  return {
    connectionId,
    name: TAVOLA_PORTRAIT_NAME,
    appearance: prompt,
    purpose: "avatar",
    ...(referenceImages.length > 0 ? { referenceImages: referenceImages.slice(0, 4) } : {}),
    promptOverrides: [{ id: TAVOLA_PORTRAIT_OVERRIDE_ID, prompt }],
    width: 768,
    height: 960,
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

export function buildTavolaFigurePrompt(input: PortraitPromptInput, framing: ArtFraming): string {
  const name = promptText(input.personName, 120) || "the person";
  const role = promptText(input.role, 180);
  const appearance = promptText(input.appearance, 800);
  const premise = promptText(input.premise, 350);
  const tone = promptText(input.tone, 160);
  const artDirection = promptText(input.artDirection, 600);
  const composition =
    framing === "three-quarter"
      ? "Use a three-quarter composition that shows the person from the head to about the knees. " +
        "Place the head near the top of the image, centred horizontally, with the face fully visible and unobscured. "
      : "Use a full-body composition that shows the whole person from head to feet, with the face fully visible and unobscured. ";
  const referenceLine =
    framing === "full-body"
      ? "A supplied reference image shows the same person's head; keep the face and hair consistent with it. "
      : "Any supplied reference images are optional likeness aids only; the written appearance is complete without them and likeness is not guaranteed. ";
  return (
    `Paint one figure of ${name}.\n` +
    optionalLine("Public role", role) +
    optionalLine("Public appearance", appearance) +
    optionalLine("Public setting", premise) +
    optionalLine("Public tone", tone) +
    optionalLine("Art direction", artDirection) +
    composition +
    referenceLine +
    "Depict one person only, with no words, lettering, logos, captions, borders, or interface elements."
  );
}

export function figureEngineRequest(
  connectionId: string,
  input: PortraitPromptInput,
  framing: ArtFraming,
  referenceImages: readonly string[] = [],
): TavolaImageRequest {
  const prompt = buildTavolaFigurePrompt(input, framing);
  const dimensions = FIGURE_REQUEST_DIMENSIONS[framing];
  return {
    connectionId,
    name: TAVOLA_FIGURE_NAME,
    appearance: prompt,
    purpose: "avatar",
    ...(referenceImages.length > 0 ? { referenceImages: referenceImages.slice(0, 4) } : {}),
    promptOverrides: [{ id: TAVOLA_FIGURE_OVERRIDE_ID, prompt }],
    width: dimensions.width,
    height: dimensions.height,
  };
}

// One step of a person painting under the Tavola Portraits setting
// (core/settings.ts). "one" paints a single three-quarter figure whose crop
// serves as the face; "two" paints the legacy head portrait first, then a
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
      { kind: "portrait", width: 768, height: 960, reference: "owner" },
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
