// Post-publication acceptance check against the real GitHub catalog and release asset URLs.
// It starts an isolated stock Engine without certificate or proxy interception.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveReleaseConfig } from "../lib/release.mjs";
import { manifestMeta } from "../../src/manifest-meta.mjs";
import {
  apiFetch,
  createEngineProcess,
  findFreePort,
  PINNED_ENGINE_COMMIT,
  readGitCommit,
  readGitStatus,
  restartEngine,
  sanitizedParentEnv,
  sha256Hex,
  stopEngine,
  waitForHealth,
} from "./support.mjs";

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help") {
      options.help = true;
      continue;
    }
    if (!["--engine-dir", "--tag", "--owner", "--repo", "--branch", "--out"].includes(arg)) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
    options[arg.slice(2).replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  return options;
}

function usage() {
  return [
    "Usage: node scripts/platform/post-publish-check.mjs [options]",
    "  --engine-dir <dir>  Built isolated Engine checkout at the pinned commit. Or set TAVOLA_ENGINE_DIR.",
    "  --tag <tag>         Release tag. Default v<package version> or TAVOLA_RELEASE_TAG.",
    "  --owner <owner>     GitHub owner. Default jambrink or TAVOLA_RELEASE_OWNER.",
    "  --repo <repo>       GitHub repository. Default marinara-tavola or TAVOLA_RELEASE_REPO.",
    "  --branch <branch>   Catalog branch. Default catalog or TAVOLA_RELEASE_BRANCH.",
    "  --out <file>        Optional result JSON file.",
  ].join("\n");
}

async function verifyPublicUrls(config) {
  const catalogResponse = await fetch(config.catalogUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!catalogResponse.ok) throw new Error(`Catalog URL returned HTTP ${catalogResponse.status}.`);
  const catalogContentType = catalogResponse.headers.get("content-type") ?? "";
  if (!/text\/plain|application\/json/iu.test(catalogContentType)) {
    throw new Error(`Catalog URL returned unexpected Content-Type ${catalogContentType || "(missing)"}.`);
  }
  const catalogBytes = Buffer.from(await catalogResponse.arrayBuffer());
  const catalog = JSON.parse(catalogBytes.toString("utf8"));
  if (catalog.provenance?.url !== config.catalogUrl) {
    throw new Error("Published catalog provenance URL does not match the catalog URL.");
  }
  const entry = catalog.packages?.find((candidate) => candidate?.manifest?.id === config.id);
  if (!entry) throw new Error(`Published catalog has no ${config.id} entry.`);
  if (entry.manifest.version !== config.version) {
    throw new Error(
      `Published catalog ${config.id} version is ${entry.manifest.version}, expected ${config.version}.`,
    );
  }
  if (entry.artifact.url !== config.artifactUrl) {
    throw new Error(
      `Published catalog artifact URL is ${entry.artifact.url}, expected ${config.artifactUrl}.`,
    );
  }
  const redirectResponse = await fetch(config.artifactUrl, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const redirectStatus = redirectResponse.status;
  const location = redirectResponse.headers.get("location");
  if (![301, 302, 303, 307, 308].includes(redirectStatus) || !location) {
    throw new Error(`Release asset URL returned HTTP ${redirectStatus} without a redirect.`);
  }
  const redirectHost = new URL(location, config.artifactUrl).hostname.toLowerCase();
  if (redirectHost !== "release-assets.githubusercontent.com") {
    throw new Error(`Release asset redirect host is ${redirectHost}.`);
  }
  await redirectResponse.body?.cancel().catch(() => undefined);
  const assetResponse = await fetch(config.artifactUrl, { signal: AbortSignal.timeout(120_000) });
  if (!assetResponse.ok) throw new Error(`Release asset download returned HTTP ${assetResponse.status}.`);
  const assetContentType = assetResponse.headers.get("content-type") ?? "";
  if (!assetContentType.includes("application/octet-stream")) {
    throw new Error(`Release asset returned unexpected Content-Type ${assetContentType || "(missing)"}.`);
  }
  const assetBytes = Buffer.from(await assetResponse.arrayBuffer());
  const assetSha = sha256Hex(assetBytes);
  if (assetSha !== entry.artifact.sha256 || assetBytes.length !== entry.artifact.bytes) {
    throw new Error("Downloaded release asset does not match the published catalog hash and size.");
  }
  return {
    catalog: {
      status: catalogResponse.status,
      contentType: catalogContentType,
      bytes: catalogBytes.length,
      sha256: sha256Hex(catalogBytes),
      packageCount: catalog.packages.length,
      tavolaVersion: entry.manifest.version,
      artifactUrl: entry.artifact.url,
      artifactSha256: entry.artifact.sha256,
    },
    releaseAsset: {
      redirectStatus,
      redirectHost,
      status: assetResponse.status,
      contentType: assetContentType,
      bytes: assetBytes.length,
      sha256: assetSha,
    },
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const engineDir = path.resolve(options.engineDir ?? process.env.TAVOLA_ENGINE_DIR ?? "");
  if (!options.engineDir && !process.env.TAVOLA_ENGINE_DIR) {
    throw new Error("Set TAVOLA_ENGINE_DIR or pass --engine-dir.");
  }
  if (!existsSync(engineDir)) throw new Error("The Engine directory does not exist.");
  const serverEntry = path.join(engineDir, "packages", "server", "dist", "index.js");
  const clientEntry = path.join(engineDir, "packages", "client", "dist", "index.html");
  if (!existsSync(serverEntry) || !existsSync(clientEntry)) {
    throw new Error("The Engine checkout is not built.");
  }
  const commit = readGitCommit(engineDir);
  if (commit !== PINNED_ENGINE_COMMIT) {
    throw new Error(`Engine HEAD is ${commit}; expected ${PINNED_ENGINE_COMMIT}.`);
  }
  const statusBefore = readGitStatus(engineDir);
  const config = resolveReleaseConfig({
    version: manifestMeta.version,
    id: manifestMeta.id,
    tag: options.tag,
    owner: options.owner,
    repo: options.repo,
    branch: options.branch,
    mirror: "post-publish-check",
    env: process.env,
  });
  const workDir = path.resolve(
    process.env.TAVOLA_POST_PUBLISH_WORK_DIR || path.join(os.tmpdir(), `tavola-post-publish-${Date.now()}`),
  );
  const dataDir = path.join(workDir, "data");
  await mkdir(dataDir, { recursive: true });
  const publicChecks = await verifyPublicUrls(config);

  const env = sanitizedParentEnv();
  for (const key of Object.keys(env)) {
    if (key.startsWith("TAVOLA_")) delete env[key];
  }
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  Object.assign(env, {
    DATA_DIR: dataDir,
    MARINARA_ENV_FILE: path.join(dataDir, ".env"),
    PORT: String(port),
    HOST: "127.0.0.1",
    MARINARA_AGENT_CATALOG_URL: config.catalogUrl,
    AUTO_OPEN_BROWSER: "false",
    AUTO_CREATE_DEFAULT_CONNECTION: "false",
    MARINARA_ENV_WATCH: "0",
    LOG_LEVEL: "info",
    LOG_DISABLE_REQUEST_LOGGING: "true",
  });
  let engineProcess = null;
  let result = null;
  let health = null;
  try {
    engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets: [],
      logName: "post-publish-engine.log",
    });
    health = await waitForHealth(baseUrl, 90_000);
    const catalogResponse = await apiFetch(baseUrl, "/api/capability-packages/catalog", {
      timeoutMs: 30_000,
    });
    if (catalogResponse.status !== 200) {
      throw new Error(`Engine catalog returned HTTP ${catalogResponse.status}.`);
    }
    const catalog = catalogResponse.json;
    if (catalog.provenance?.url !== config.catalogUrl) {
      throw new Error("Engine catalog provenance URL does not match the published catalog URL.");
    }
    const entry = catalog.packages?.find((candidate) => candidate?.manifest?.id === config.id);
    if (!entry) throw new Error("Engine catalog does not list Tavola.");
    if (entry.artifact.url !== config.artifactUrl) {
      throw new Error("Engine catalog artifact URL does not match the published release asset URL.");
    }
    const install = await apiFetch(baseUrl, `/api/capability-packages/${config.id}/install`, {
      method: "POST",
      body: {
        expectedVersion: entry.manifest.version,
        expectedArtifactSha256: entry.artifact.sha256,
        locale: "en",
      },
      timeoutMs: 90_000,
    });
    if (install.status !== 200 || install.json?.id !== config.id) {
      throw new Error(`Engine install failed with HTTP ${install.status}.`);
    }
    if (install.json.status !== "restart-required") {
      throw new Error(`Engine install status was ${install.json.status}; expected restart-required.`);
    }
    await restartEngine(baseUrl, engineProcess);
    const installedResponse = await apiFetch(baseUrl, "/api/capability-packages/installed");
    const installed = installedResponse.json?.find((candidate) => candidate.id === config.id);
    if (!installed || installed.status !== "active" || installed.readiness !== "ready") {
      throw new Error("Tavola did not become active and ready after the restart.");
    }
    if (installed.version !== entry.manifest.version) {
      throw new Error("Installed Tavola version does not match the published catalog version.");
    }
    const routeCheck = await apiFetch(baseUrl, `/api/${config.id}/campaigns`);
    if (routeCheck.status !== 200) {
      throw new Error(`Tavola route check failed with HTTP ${routeCheck.status}.`);
    }
    result = {
      schemaVersion: 1,
      mode: "real-github-urls",
      proxyInterception: false,
      engine: {
        commit,
        version: typeof health?.version === "string" ? health.version : null,
      },
      catalogUrl: config.catalogUrl,
      artifactUrl: config.artifactUrl,
      publicChecks,
      engineChecks: {
        catalogStatus: catalogResponse.status,
        packageCount: catalog.packages.length,
        provenanceUrl: catalog.provenance.url,
        tavolaVersion: entry.manifest.version,
        installStatus: install.status,
        installedStatus: installed.status,
        installedReadiness: installed.readiness,
        routeStatus: routeCheck.status,
      },
      cleanup: {},
    };
  } finally {
    const stopResult = await stopEngine(engineProcess, baseUrl).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    const statusAfter = readGitStatus(engineDir);
    if (result) {
      result.cleanup = {
        engineStopped: stopResult.stopped === true,
        healthUnreachable: stopResult.healthReachable === false,
        engineStatusClean: statusAfter === "",
        engineStatusUnchanged: statusAfter === statusBefore,
      };
    }
  }
  if (!result) throw new Error("Post-publication check did not complete.");
  if (options.out) {
    await writeFile(path.resolve(options.out), `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify(result, null, 2));
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
