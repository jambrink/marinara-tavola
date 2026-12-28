import { truncateCodePoints } from "./canonical.ts";

// Tavola-owned image request and prompt construction. No Engine prompt text is
// read or reused here. Public campaign setup and the viewed public Turn are the
// only text inputs.

export const TAVOLA_SCENE_NAME = "tavola-scene";
export const TAVOLA_SCENE_OVERRIDE_ID = "background:tavola-scene";
export const TAVOLA_PORTRAIT_NAME = "tavola-portrait";
export const TAVOLA_PORTRAIT_OVERRIDE_ID = "avatar:tavola-portrait";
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

export function expectedTavolaPrompt(request: TavolaImageRequest): string {
  return request.promptOverrides?.[0]?.prompt ?? request.appearance;
}
