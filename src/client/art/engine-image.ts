// Narrow gateway seam to Engine's saved-connection avatar-generation route.
// This module alone calls avatar-generation with purpose "avatar" or
// "background". It has no provider-specific branches (Stable Horde, ComfyUI,
// SwarmUI, and OpenAI-compatible connections all share this one request path)
// and never sees connection keys. Unit and platform tests stub `engineImageGateway`
// methods with deterministic fakes; no real Horde or paid call runs in tests.

export interface EngineImageRequest {
  connectionId: string;
  name: string;
  appearance: string;
  purpose: "avatar" | "background";
  referenceImages?: string[];
  promptOverrides?: { id: string; prompt: string }[];
  width?: number;
  height?: number;
}

export interface EngineImageResult {
  image: string;
  prompt?: string;
  model?: string;
  provider?: string;
  usedFallback?: boolean;
}

export interface EngineImagePreviewResult {
  prompt: string;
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

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function defaultFetch(input: string, init: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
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
): Promise<Record<string, unknown>> {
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
  return payload as Record<string, unknown>;
}

export async function generateEngineImage(
  request: EngineImageRequest,
  options?: { signal?: AbortSignal; fetchImpl?: FetchLike },
): Promise<EngineImageResult> {
  validateRequest(request);
  const payload = await postGateway(AVATAR_GENERATION_URL, requestBody(request), options);
  if (typeof payload.image !== "string" || !payload.image.startsWith("data:image/")) {
    throw new Error("The image service did not return an image data URL.");
  }
  return {
    image: payload.image,
    ...(typeof payload.prompt === "string" ? { prompt: payload.prompt } : {}),
    ...(typeof payload.model === "string" ? { model: payload.model } : {}),
    ...(typeof payload.provider === "string" ? { provider: payload.provider } : {}),
    ...(typeof payload.usedFallback === "boolean" ? { usedFallback: payload.usedFallback } : {}),
  };
}

export async function previewEngineImage(
  request: EngineImageRequest,
  options?: { signal?: AbortSignal; fetchImpl?: FetchLike },
): Promise<EngineImagePreviewResult> {
  validateRequest(request);
  const payload = await postGateway(AVATAR_GENERATION_PREVIEW_URL, requestBody(request), options);
  const items = Array.isArray(payload.items) ? payload.items : null;
  const first =
    items && items.length > 0 && items[0] !== null && typeof items[0] === "object"
      ? (items[0] as { prompt?: unknown })
      : null;
  if (!first || typeof first.prompt !== "string" || !first.prompt.trim()) {
    throw new Error("The image preview service did not return a final prompt.");
  }
  return { prompt: first.prompt };
}

// Single shared seam object. Tests replace `engineImageGateway.generate` and
// `.preview` with deterministic fakes and restore them afterwards.
export const engineImageGateway: EngineImageGateway = {
  generate: (request, signal) => generateEngineImage(request, { signal }),
  preview: (request, signal) => previewEngineImage(request, { signal }),
};
