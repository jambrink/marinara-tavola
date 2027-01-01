// Manifest source for the Tavola package. The build writes manifest.json and adds per-file hashes.
// Single source for the Capability API minor. The value 1.869 is the minimum for the host
// interfaces this package uses: persistence.documents in 1.4, language models in 1.6, the
// home-browser-tab slot in 1.8, the client host module namespace in 1.341, api.files and
// api.registerRoutes in 1.866, parsed query and body on web-route handlers in 1.868, and media
// routes in 1.869. The client feature-detects capabilityProps.ui.pickConnection, so the shared
// connection picker does not raise the minimum.
export const CAPABILITY_API_MINOR = 869;

export const manifestMeta = Object.freeze({
  schemaVersion: 2,
  capabilityApi: { major: 1, minor: CAPABILITY_API_MINOR },
  builtAgainst: {
    engineVersion: "2.5.4",
    engineCommit: "1d64edd2b2a1d78143671fb9532148bdf0076de1",
  },
  id: "tavola",
  name: "Tavola",
  version: "0.4.2",
  description:
    "A model-led tabletop campaign workspace in its own Home tab. Install the package, restart Marinara Engine when prompted, then open Home and Tavola.",
  engine: { min: "2.5.4", maxExclusive: "4.0.0" },
  kind: ["agent"],
  entrypoints: {
    agents: "agents.json",
    server: "server.mjs",
    client: "client.js",
  },
  contributions: {
    slots: ["home-browser-tab"],
    homeBrowserTab: {
      label: "Tavola",
      ariaLabel: "Open Tavola",
      iconPaths: ["assets/tavola-tab.png"],
    },
  },
  permissions: ["ui", "routes", "storage", "network"],
  restartRequired: true,
  // Fixed on purpose: the catalog embeds this as generatedAt, and repeated builds must
  // stay byte-identical (tests/build.test.mjs compares them). Never derive it from
  // wall-clock time.
  catalogGeneratedAt: "2026-12-14T00:00:00.000Z",
});
