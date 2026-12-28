import type { CapabilityActivationContext } from "./host-types.ts";
import { tavolaWebRoutes } from "./routes.ts";
import { createTavolaService, PACKAGE_ROUTE_PREFIX } from "./service.ts";

export async function activate(context: CapabilityActivationContext): Promise<() => void> {
  const runtime = context.api.runtime;
  if (
    !runtime ||
    !runtime.persistence ||
    !runtime.persistence.documents ||
    !runtime.languageModels ||
    !runtime.languageModels.resolveForRequest ||
    !runtime.logger
  ) {
    throw new Error("Tavola needs the Engine persistence documents and language model facades.");
  }
  if (typeof context.api.registerRoutes !== "function") {
    throw new Error("Tavola needs the Engine web route registration facade (Capability API 1.866).");
  }
  if (!context.api.files || typeof context.api.files.read !== "function") {
    throw new Error("Tavola needs the Engine package files facade (Capability API 1.866).");
  }
  const service = createTavolaService({
    documents: runtime.persistence.documents,
    languageModels: runtime.languageModels,
    logger: runtime.logger,
    files: context.api.files,
    ...(context.api.media ? { media: context.api.media } : {}),
    ...(runtime.resources ? { resources: runtime.resources } : {}),
    ...(runtime.sprites ? { sprites: runtime.sprites } : {}),
  });
  const cleanupRoutes = await context.api.registerRoutes(tavolaWebRoutes(service), {
    prefix: PACKAGE_ROUTE_PREFIX,
  });
  return () => {
    service.dispose();
    void cleanupRoutes();
  };
}
