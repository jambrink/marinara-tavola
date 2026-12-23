// Manifest source for the Tavola package. The build writes manifest.json and adds per-file hashes.
// Single source for the Capability API minor. The value 1.341 is the minimum for the Milestone 1
// host facades and client host members: persistence.documents in 1.4, language models and
// privileged routes in 1.6, the home-browser-tab slot in 1.8, and the client host module
// namespace in 1.341. The client feature-detects capabilityProps.ui.pickConnection, so the
// shared connection picker does not raise the minimum. A later release raises the minimum when
// it adopts the host character or persona pickers.
export const CAPABILITY_API_MINOR = 341;

export const manifestMeta = Object.freeze({
  schemaVersion: 2,
  capabilityApi: { major: 1, minor: CAPABILITY_API_MINOR },
  builtAgainst: {
    engineVersion: "2.5.3",
    engineCommit: "c5a55b0e430a8a80b68fce284edc54a90cfdc7ac",
  },
  id: "tavola",
  name: "Tavola",
  version: "0.3.0-beta.10",
  description:
    "A model-led tabletop campaign workspace in its own Home tab. Install the package, restart Marinara Engine when prompted, then open Home and Tavola.",
  engine: { min: "2.5.3", maxExclusive: "4.0.0" },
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
  catalogGeneratedAt: "2026-12-14T00:00:00.000Z",
});
