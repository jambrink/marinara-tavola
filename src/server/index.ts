import type { CapabilityActivationContext } from "./host-types.ts";
import { registerTavolaRoutes } from "./routes.ts";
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
  if (typeof context.api.registerPrivilegedRoutes !== "function") {
    throw new Error("Tavola needs the Engine privileged route registration facade.");
  }
  const service = createTavolaService({
    documents: runtime.persistence.documents,
    languageModels: runtime.languageModels,
    logger: runtime.logger,
  });
  const cleanupRoutes = await context.api.registerPrivilegedRoutes(
    async (app) => {
      registerTavolaRoutes(app, service);
    },
    { prefix: PACKAGE_ROUTE_PREFIX },
  );
  return () => {
    service.dispose();
    void cleanupRoutes();
  };
}
