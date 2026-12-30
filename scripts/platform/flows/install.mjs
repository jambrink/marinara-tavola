import assert from "node:assert/strict";
import { readStoredDocument, parseStoredData, waitForCondition } from "./shared.mjs";
import {
  apiInstallPackage,
  apiInstalledPackage,
  CATALOG_BASE_PATH,
  CATALOG_BASE_URL,
  CATALOG_URL,
  PACKAGE_ID,
  restartEngine,
  sha256Hex,
} from "../support.mjs";

// Records a passed required assertion. The node:assert call above it is the
// actual check; this records the outcome for the required-assertion manifest.
// When the assert throws, the record is never reached and the step fails.
function recordPass(ctx, id) {
  ctx.assertions?.record(id, "pass");
}

export async function runCatalogStep(ctx) {
  const response = await ctx.api("/api/capability-packages/catalog", { timeoutMs: 30_000 });
  assert.equal(response.status, 200, `catalog HTTP status: ${response.status}`);
  recordPass(ctx, "catalog.http_200");
  const catalog = response.json;
  assert.equal(catalog.provenance?.kind, "custom", "catalog provenance kind");
  recordPass(ctx, "catalog.provenance_custom");
  assert.equal(catalog.provenance?.url, CATALOG_URL, "catalog provenance URL");
  recordPass(ctx, "catalog.provenance_url");
  const entry = catalog.packages?.find((candidate) => candidate?.manifest?.id === PACKAGE_ID);
  assert.ok(entry, "tavola entry present in catalog");
  recordPass(ctx, "catalog.tavola_entry_present");
  assert.equal(entry.manifest.version, ctx.manifest.version, "tavola version");
  recordPass(ctx, "catalog.version_matches_build");
  assert.equal(entry.artifact.url, `${CATALOG_BASE_URL}/${ctx.artifactName}`, "tavola artifact URL");
  recordPass(ctx, "catalog.artifact_url_matches");
  assert.equal(entry.artifact.sha256, ctx.artifactSha, "tavola artifact sha256");
  recordPass(ctx, "catalog.artifact_sha256_matches");
  assert.equal(entry.artifact.bytes, ctx.artifactBytes, "tavola artifact bytes");
  recordPass(ctx, "catalog.artifact_bytes_match");
  assert.deepStrictEqual(entry.manifest, ctx.manifest, "tavola manifest matches build");
  recordPass(ctx, "catalog.manifest_matches_build");
  const catalogHits = ctx.catalogServer.requestLog.filter(
    (hit) => hit.path === `${CATALOG_BASE_PATH}/catalog.json` && hit.status === 200,
  );
  assert.ok(catalogHits.length > 0, "Engine fetched the catalog through the HTTPS server");
  recordPass(ctx, "catalog.fetched_through_https");
  return {
    summary: `The Engine catalog listed Tavola ${entry.manifest.version} with the built artifact URL, SHA-256, and byte length.`,
    catalogUrl: CATALOG_URL,
    provenanceKind: catalog.provenance.kind,
    packageCount: catalog.packages.length,
    tavola: {
      manifestId: entry.manifest.id,
      version: entry.manifest.version,
      artifactUrl: entry.artifact.url,
      artifactSha256: entry.artifact.sha256,
      artifactBytes: entry.artifact.bytes,
      capabilityApi: entry.manifest.capabilityApi,
    },
    catalogRequestHits: catalogHits.length,
  };
}

export async function runInstallStep(ctx) {
  const { manifest, artifactSha } = ctx;
  const install = await apiInstallPackage(ctx.engineBase, PACKAGE_ID, {
    expectedVersion: manifest.version,
    expectedArtifactSha256: artifactSha,
    timeoutMs: 60_000,
  });
  assert.equal(install.status, 200, `install HTTP status: ${install.status} ${install.text.slice(0, 200)}`);
  recordPass(ctx, "install.http_200");
  assert.equal(install.json?.id, PACKAGE_ID, "install response id");
  assert.equal(install.json?.version, manifest.version, "install response version");
  recordPass(ctx, "install.response_identity");
  assert.equal(install.json?.status, "restart-required", "install status before restart");
  recordPass(ctx, "install.restart_required");
  const artifactHits = ctx.catalogServer.requestLog.filter(
    (hit) => hit.path === `${CATALOG_BASE_PATH}/${ctx.artifactName}` && hit.status === 200,
  );
  assert.ok(artifactHits.length > 0, "Engine downloaded the ZIP from the HTTPS catalog server");
  recordPass(ctx, "install.artifact_downloaded");

  const restart = await restartEngine(ctx.engineBase, ctx.engineProcess);
  assert.equal(restart.bootIdChanged, true, "Engine bootId changed after install restart");
  recordPass(ctx, "install.restart_boot_id_changed");
  delete restart.bootIdBefore;
  delete restart.bootIdAfter;

  const { response: installedResponse, installed: installedTavola } = await apiInstalledPackage(
    ctx.engineBase,
    PACKAGE_ID,
  );
  assert.equal(installedResponse.status, 200, "installed list status");
  assert.ok(installedTavola, "tavola in installed list");
  assert.equal(installedTavola.status, "active", "installed status");
  assert.equal(installedTavola.readiness, "ready", "installed readiness");
  assert.equal(installedTavola.error, null, "installed error");
  assert.equal(installedTavola.version, manifest.version, "installed version");
  recordPass(ctx, "install.active_and_ready");

  const health = await ctx.api("/api/health");
  assert.equal(health.status, 200, "health status");
  assert.equal(health.json?.capabilityPackages?.status, "ok", "health capability packages status");
  const diagnostic = health.json?.capabilityPackages?.packages?.find((entry) => entry.id === PACKAGE_ID);
  assert.ok(diagnostic, "health diagnostic for tavola");
  assert.equal(diagnostic.status, "active", "health diagnostic status");
  assert.equal(diagnostic.readiness, "ready", "health diagnostic readiness");
  assert.equal(diagnostic.ready, true, "health diagnostic ready");
  assert.equal(diagnostic.hasServer, true, "health diagnostic has server");
  assert.equal(diagnostic.hasClient, true, "health diagnostic has client");
  recordPass(ctx, "install.health_ok");

  const clientResponse = await fetch(`${ctx.engineBase}/api/capability-packages/${PACKAGE_ID}/client`, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(clientResponse.status, 200, "client bundle status");
  assert.match(clientResponse.headers.get("content-type") ?? "", /text\/javascript/iu);
  const clientBytes = Buffer.from(await clientResponse.arrayBuffer());
  const clientManifest = manifest.files.find((file) => file.path === manifest.entrypoints.client);
  assert.equal(clientBytes.length, clientManifest.bytes, "client bundle byte length");
  assert.equal(sha256Hex(clientBytes), clientManifest.sha256, "client bundle sha256");
  assert.ok(
    clientBytes.toString("utf8").includes("marinara-capability-tavola"),
    "client bundle registers the element tag",
  );
  recordPass(ctx, "install.client_bundle_matches");

  const assetPath = manifest.contributions.homeBrowserTab.iconPaths[0];
  const assetResponse = await fetch(
    `${ctx.engineBase}/api/capability-packages/${PACKAGE_ID}/assets/${assetPath}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(assetResponse.status, 200, "icon asset status");
  assert.equal(assetResponse.headers.get("content-type"), "image/png", "icon asset content type");
  const assetBytes = Buffer.from(await assetResponse.arrayBuffer());
  const assetManifest = manifest.files.find((file) => file.path === assetPath);
  assert.equal(sha256Hex(assetBytes), assetManifest.sha256, "icon asset sha256");
  recordPass(ctx, "install.icon_asset_matches");

  const routeResponse = await ctx.api(`/api/${PACKAGE_ID}/campaigns`);
  assert.equal(routeResponse.status, 200, `Tavola route status after activation: ${routeResponse.status}`);
  assert.deepEqual(routeResponse.json, { campaigns: [] }, "Tavola campaign list is initially empty");
  recordPass(ctx, "install.route_empty_campaigns");

  // Create one probe campaign before uninstall to prove document retention.
  const probeTitle = "Install Persistence Probe";
  const probePremise = "A quiet harbor for the install persistence check.";
  const created = await ctx.api("/api/tavola/campaigns", {
    method: "POST",
    body: {
      title: probeTitle,
      premise: probePremise,
      tone: "calm",
      playerName: "Mara",
      playerDescription: "A ferry pilot.",
      narratorConnectionId: null,
    },
  });
  assert.equal(created.status, 201, `probe campaign create status: ${created.status}`);
  const probeId = created.json?.campaign?.id;
  const probeRevision = created.json?.revision;
  assert.match(probeId ?? "", /^tavola:campaign:/u, "probe campaign id");
  assert.ok(Number.isInteger(probeRevision) && probeRevision >= 1, "probe campaign revision");
  recordPass(ctx, "install.probe_campaign_created");

  const removed = await ctx.api(`/api/capability-packages/${PACKAGE_ID}`, { method: "DELETE" });
  assert.equal(removed.status, 200, `uninstall HTTP status: ${removed.status}`);
  assert.equal(removed.json?.restartRequired, true, "uninstall reports restartRequired");
  recordPass(ctx, "install.uninstall_http_200");
  const immediateRoute = await ctx.api(`/api/${PACKAGE_ID}/campaigns`);
  assert.equal(immediateRoute.status, 404, `route after uninstall was ${immediateRoute.status}`);

  const uninstallRestart = await restartEngine(ctx.engineBase, ctx.engineProcess);
  assert.equal(uninstallRestart.bootIdChanged, true, "restart after uninstall changed bootId");
  delete uninstallRestart.bootIdBefore;
  delete uninstallRestart.bootIdAfter;
  const routeAfterRestart = await ctx.api(`/api/${PACKAGE_ID}/campaigns`);
  assert.equal(routeAfterRestart.status, 404, "route absent after restart");
  recordPass(ctx, "install.route_absent_after_uninstall");
  const installedAfterRemove = await ctx.api("/api/capability-packages/installed");
  assert.equal(
    installedAfterRemove.json?.some((entry) => entry.id === PACKAGE_ID),
    false,
    "tavola removed from installed list",
  );

  let probeRow = null;
  await waitForCondition(
    async () => {
      probeRow = await readStoredDocument(ctx, "campaign", probeId);
      return Boolean(probeRow);
    },
    10_000,
    "probe campaign row remains on disk after uninstall",
  );
  assert.equal(probeRow.revision, probeRevision, "probe row revision after uninstall");
  assert.equal(probeRow.name, probeTitle, "probe row name after uninstall");
  const probeData = parseStoredData(probeRow);
  assert.ok(
    typeof probeData?.premise === "string" && probeData.premise.includes(probePremise),
    "probe row data remains on disk after uninstall",
  );
  recordPass(ctx, "install.probe_row_retained");

  const reinstall = await apiInstallPackage(ctx.engineBase, PACKAGE_ID, {
    expectedVersion: manifest.version,
    expectedArtifactSha256: artifactSha,
    timeoutMs: 60_000,
  });
  assert.equal(reinstall.status, 200, `reinstall HTTP status: ${reinstall.status}`);
  assert.equal(reinstall.json?.status, "restart-required", "reinstall status before restart");
  recordPass(ctx, "install.reinstall_http_200");
  const reinstallRestart = await restartEngine(ctx.engineBase, ctx.engineProcess);
  assert.equal(reinstallRestart.bootIdChanged, true, "restart after reinstall changed bootId");
  delete reinstallRestart.bootIdBefore;
  delete reinstallRestart.bootIdAfter;

  const { installed: reinstalled } = await apiInstalledPackage(ctx.engineBase, PACKAGE_ID);
  assert.equal(reinstalled?.status, "active", "reinstalled active");
  assert.equal(reinstalled?.readiness, "ready", "reinstalled ready");
  const campaignsAfter = await ctx.api(`/api/${PACKAGE_ID}/campaigns`);
  assert.equal(campaignsAfter.status, 200, "campaign list after reinstall");
  const restored = campaignsAfter.json?.campaigns?.find((entry) => entry.id === probeId);
  assert.ok(restored, "probe campaign listed after reinstall");
  assert.equal(restored.revision, probeRevision, "probe campaign revision restored");
  assert.equal(restored.title, probeTitle, "probe campaign title restored");
  const detailRestored = await ctx.api(`/api/${PACKAGE_ID}/campaigns/${encodeURIComponent(probeId)}`);
  assert.equal(detailRestored.status, 200, "probe campaign detail after reinstall");
  assert.equal(detailRestored.json?.revision, probeRevision, "probe detail revision restored");
  assert.equal(detailRestored.json?.campaign?.premise, probePremise, "probe premise restored");
  recordPass(ctx, "install.campaign_restored");

  return {
    summary:
      "Install returned restart-required. After restart, Tavola was active and ready with matching client and icon bytes. Uninstall removed the routes and kept the probe campaign row on disk. Reinstall and restart restored the same campaign and revision.",
    installStatus: install.json.status,
    restart,
    installed: {
      status: installedTavola.status,
      readiness: installedTavola.readiness,
      version: installedTavola.version,
      error: installedTavola.error,
    },
    health: {
      version: health.json.version,
      commit: health.json.commit,
      capabilityPackagesStatus: health.json.capabilityPackages.status,
    },
    clientBundle: {
      status: clientResponse.status,
      contentType: clientResponse.headers.get("content-type"),
      bytes: clientBytes.length,
      sha256: sha256Hex(clientBytes),
    },
    iconAsset: {
      status: assetResponse.status,
      contentType: assetResponse.headers.get("content-type"),
      bytes: assetBytes.length,
      sha256: sha256Hex(assetBytes),
    },
    routeStatus: routeResponse.status,
    artifactRequestHits: artifactHits.length,
    persistenceProbe: {
      campaignId: probeId,
      revision: probeRevision,
      uninstall: {
        status: removed.status,
        restartRequired: removed.json.restartRequired,
        immediateRouteStatus: immediateRoute.status,
        afterRestartRouteStatus: routeAfterRestart.status,
        rowRetained: true,
      },
      reinstall: {
        status: reinstall.status,
        finalStatus: reinstalled.status,
        finalReadiness: reinstalled.readiness,
        campaignRestored: true,
        revisionRestored: detailRestored.json.revision,
      },
    },
  };
}
