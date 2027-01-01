// Narrow gateway seam to Engine's saved-connection avatar-generation route.
// This module alone calls avatar-generation with purpose "avatar" or
// "background". It has no provider-specific branches (Stable Horde, ComfyUI,
// SwarmUI, and OpenAI-compatible connections all share this one request path)
// and never sees connection keys. Unit and platform tests stub `engineImageGateway`
// methods with deterministic fakes; no real Horde or paid call runs in tests.

import { COMPATIBLE_IMAGE_ENGINE_MESSAGE, type TavolaImageRequest } from "../../core/art-generation.ts";

export type EngineImageRequest = TavolaImageRequest;

export interface EngineImageResult {
  image: string;
  prompt?: string;
  model?: string;
  provider?: string;
  usedFallback?: boolean;
}

export interface EngineImagePreviewResult {
  prompt: string;
  negativePrompt?: string;
}

export interface EngineImageGateway {
  generate(request: EngineImageRequest, signal?: AbortSignal): Promise<EngineImageResult>;
  preview(request: EngineImageRequest, signal?: AbortSignal): Promise<EngineImagePreviewResult>;
}

const AVATAR_GENERATION_URL = "/api/characters/avatar-generation";
const AVATAR_GENERATION_PREVIEW_URL = "/api/characters/avatar-generation/preview";
const CSRF_HEADER = "x-marinara-csrf";
const CSRF_VALUE = "1";
const MAX_REFERENCE_IMAGES = 4;
const MAX_ERROR_MESSAGE = 240;

// Engine 2.5.4 sends encodeURIComponent(JSON.stringify(notice)). Older simple
// values also count. Presence is the signal; an absent or empty header is not.
export function hasGenerationFallbackHeader(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function defaultFetch(input: string, init: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

// Engine 2.5.4 applies promptOverrides during avatar generation. Later 2.x and
// 3.x releases are accepted by Tavola's existing Engine range. Unknown versions
// fail closed instead of risking an Engine-written prompt.
export function engineVersionSupportsImageOverrides(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/u.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return major > 2 || (major === 2 && (minor > 5 || (minor === 5 && patch >= 4)));
}

async function requireCompatibleImageEngine(options?: { fetchImpl?: FetchLike }): Promise<void> {
  const fetchImpl = options?.fetchImpl ?? defaultFetch;
  const response = await fetchImpl("/api/health", {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(COMPATIBLE_IMAGE_ENGINE_MESSAGE);
  const payload = (await response.json().catch(() => null)) as { version?: unknown } | null;
  if (!engineVersionSupportsImageOverrides(payload?.version)) {
    throw new Error(COMPATIBLE_IMAGE_ENGINE_MESSAGE);
  }
}

// Reads the Engine version once for the automatic-painting gate. Fail closed:
// an unreachable health route, an unreadable payload, or an unknown version all
// answer false, so automatic painting never starts against an unverified Engine.
export async function readEngineImageCompatibility(options?: { fetchImpl?: FetchLike }): Promise<boolean> {
  const fetchImpl = options?.fetchImpl ?? defaultFetch;
  try {
    const response = await fetchImpl("/api/health", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return false;
    const payload = (await response.json().catch(() => null)) as { version?: unknown } | null;
    return engineVersionSupportsImageOverrides(payload?.version);
  } catch {
    return false;
  }
}

function validateRequest(request: EngineImageRequest): void {
  if (!request || typeof request.connectionId !== "string" || !request.connectionId.trim()) {
    throw new Error("An image connection is required before painting.");
  }
  if (request.purpose !== "avatar" && request.purpose !== "background") {
    throw new Error("Image purpose must be avatar or background.");
  }
  if (typeof request.appearance !== "string" || !request.appearance.trim()) {
    throw new Error("An image description is required before painting.");
  }
}

function requestBody(request: EngineImageRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    connectionId: request.connectionId,
    name: request.name,
    appearance: request.appearance,
    purpose: request.purpose,
  };
  if (request.referenceImages && request.referenceImages.length > 0) {
    body.referenceImages = request.referenceImages.slice(0, MAX_REFERENCE_IMAGES);
  }
  if (request.promptOverrides && request.promptOverrides.length > 0) {
    body.promptOverrides = request.promptOverrides.map((entry) => ({
      id: entry.id,
      prompt: entry.prompt,
      ...(entry.negativePrompt !== undefined ? { negativePrompt: entry.negativePrompt } : {}),
    }));
  }
  if (request.width !== undefined) body.width = request.width;
  if (request.height !== undefined) body.height = request.height;
  return body;
}

async function postGateway(
  url: string,
  body: Record<string, unknown>,
  options?: { signal?: AbortSignal; fetchImpl?: FetchLike },
): Promise<{ payload: Record<string, unknown>; fallbackUsed: boolean }> {
  const fetchImpl = options?.fetchImpl ?? defaultFetch;
  const response = await fetchImpl(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      [CSRF_HEADER]: CSRF_VALUE,
    },
    body: JSON.stringify(body),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail =
      payload !== null &&
      typeof payload === "object" &&
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error.slice(0, MAX_ERROR_MESSAGE)
        : `The image service returned HTTP ${response.status}.`;
    throw new Error(detail);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("The image service returned an unreadable response.");
  }
  return {
    payload: payload as Record<string, unknown>,
    fallbackUsed: hasGenerationFallbackHeader(response.headers.get("x-marinara-fallback-used")),
  };
}

export async function generateEngineImage(
  request: EngineImageRequest,
  options?: { signal?: AbortSignal; fetchImpl?: FetchLike },
): Promise<EngineImageResult> {
  validateRequest(request);
  await requireCompatibleImageEngine(options);
  const { payload, fallbackUsed } = await postGateway(AVATAR_GENERATION_URL, requestBody(request), options);
  if (typeof payload.image !== "string" || !payload.image.startsWith("data:image/")) {
    throw new Error("The image service did not return an image data URL.");
  }
  return {
    image: payload.image,
    ...(typeof payload.prompt === "string" ? { prompt: payload.prompt } : {}),
    ...(typeof payload.model === "string" ? { model: payload.model } : {}),
    ...(typeof payload.provider === "string" ? { provider: payload.provider } : {}),
    usedFallback: fallbackUsed || payload.usedFallback === true,
  };
}

export async function previewEngineImage(
  request: EngineImageRequest,
  options?: { signal?: AbortSignal; fetchImpl?: FetchLike },
): Promise<EngineImagePreviewResult> {
  validateRequest(request);
  const { payload } = await postGateway(AVATAR_GENERATION_PREVIEW_URL, requestBody(request), options);
  const items = Array.isArray(payload.items) ? payload.items : null;
  const first =
    items && items.length > 0 && items[0] !== null && typeof items[0] === "object"
      ? (items[0] as { prompt?: unknown })
      : null;
  if (!first || typeof first.prompt !== "string" || !first.prompt.trim()) {
    throw new Error("The image preview service did not return a final prompt.");
  }
  return {
    prompt: first.prompt,
    ...(typeof (first as { negativePrompt?: unknown }).negativePrompt === "string"
      ? { negativePrompt: (first as { negativePrompt: string }).negativePrompt }
      : {}),
  };
}

// Single shared seam object. Tests replace `engineImageGateway.generate` and
// `.preview` with deterministic fakes and restore them afterwards. A browser
// proof may install the same two methods before the bundle loads; without that
// explicit double, every call uses the real Engine route below.
interface ImageGatewayGlobal {
  __TAVOLA_IMAGE_FAKE__?: Partial<EngineImageGateway>;
}

function installedFake(): Partial<EngineImageGateway> | undefined {
  return (globalThis as ImageGatewayGlobal).__TAVOLA_IMAGE_FAKE__;
}

export const engineImageGateway: EngineImageGateway = {
  generate: (request, signal) => {
    const fake = installedFake()?.generate;
    return fake ? fake(request, signal) : generateEngineImage(request, { signal });
  },
  preview: (request, signal) => {
    const fake = installedFake()?.preview;
    return fake ? fake(request, signal) : previewEngineImage(request, { signal });
  },
};
