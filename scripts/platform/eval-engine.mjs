// Starts an isolated stock Engine for the model evaluation CLI.
// It installs Tavola from a local HTTPS catalog, creates one saved Connection
// for the model host in the environment, and stays running until STOP exists
// in the work directory or the process receives a stop signal.
//
// Environment:
//   TAVOLA_ENGINE_DIR                  built Engine checkout at the pinned commit
//   TAVOLA_EVAL_WORK_DIR               fresh work directory (data, certificates, logs)
//   TAVOLA_PLATFORM_MODEL_BASE_URL     OpenAI-compatible model base URL
//   TAVOLA_PLATFORM_MODEL_API_KEY      model API key (never written to disk or logs)
//   TAVOLA_PLATFORM_MODEL_NAME         model name (optional; read from /models when unset)
//   TAVOLA_EVAL_CONNECTION_NAME        saved Connection display name (optional)

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  apiFetch,
  buildEngineEnv,
  CATALOG_BASE_URL,
  CATALOG_URL,
  createEngineProcess,
  delay,
  findFreePort,
  findLanIPv4,
  generateCertificates,
  modelHostFromUrl,
  PACKAGE_ID,
  PINNED_ENGINE_COMMIT,
  platformBuildDir,
  randomCredential,
  readGitCommit,
  restartEngine,
  runCommand,
  sha256Hex,
  startCatalogServer,
  stopEngine,
  waitForHealth,
} from "./support.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function discoverModel(baseUrl, apiKey, configuredName) {
  if (configuredName) return configuredName;
  const modelsResponse = await fetch(`${baseUrl.replace(/\/+$/u, "")}/models`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!modelsResponse.ok) {
    throw new Error(`Model list request failed with HTTP ${modelsResponse.status}.`);
  }
  const listed = await modelsResponse.json();
  const name = listed?.data?.[0]?.id;
  if (typeof name !== "string" || !name) {
    throw new Error("Could not discover a model ID from /models.");
  }
  return name;
}

async function main() {
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  if (!engineDir) {
    throw new Error("Set TAVOLA_ENGINE_DIR to the built Engine checkout.");
  }
  const workDir = path.resolve(
    process.env.TAVOLA_EVAL_WORK_DIR || path.join(os.tmpdir(), `tavola-eval-${Date.now()}`),
  );
  const modelBaseUrl = process.env.TAVOLA_PLATFORM_MODEL_BASE_URL?.trim() || "";
  const modelApiKey = process.env.TAVOLA_PLATFORM_MODEL_API_KEY || "";
  const modelNameEnv = process.env.TAVOLA_PLATFORM_MODEL_NAME?.trim() || "";
  const connectionName = process.env.TAVOLA_EVAL_CONNECTION_NAME?.trim() || "Tavola evaluation connection";
  if (!modelBaseUrl || !modelApiKey) {
    throw new Error(
      "Set TAVOLA_PLATFORM_MODEL_BASE_URL and TAVOLA_PLATFORM_MODEL_API_KEY for the saved Connection.",
    );
  }
  if (existsSync(path.join(workDir, "data"))) {
    throw new Error("TAVOLA_EVAL_WORK_DIR must be a fresh directory without a data folder.");
  }
  if (!existsSync(engineDir)) throw new Error("TAVOLA_ENGINE_DIR does not exist.");
  const serverEntry = path.join(engineDir, "packages", "server", "dist", "index.js");
  if (!existsSync(serverEntry)) {
    throw new Error("The Engine checkout is not built.");
  }
  const engineCommit = readGitCommit(engineDir);
  if (engineCommit !== PINNED_ENGINE_COMMIT) {
    throw new Error(`Engine HEAD is ${engineCommit}; expected ${PINNED_ENGINE_COMMIT}.`);
  }
  await mkdir(workDir, { recursive: true });

  const credentials = {
    username: randomCredential(6, "tavola-eval-"),
    password: randomCredential(24),
  };
  const redactionSecrets = [credentials.username, credentials.password, modelApiKey].filter(Boolean);
  const modelHost = modelHostFromUrl(modelBaseUrl);
  const stopPath = path.join(workDir, "STOP");
  const statePath = path.join(workDir, "eval-engine-state.json");
  const stoppedPath = path.join(workDir, "stopped");

  let catalogServer = null;
  let engineProcess = null;
  let engineBase = null;
  let stopRequested = false;
  const requestStop = () => {
    stopRequested = true;
  };
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);

  try {
    const modelName = await discoverModel(modelBaseUrl, modelApiKey, modelNameEnv);
    const distDir = platformBuildDir(workDir, "eval");
    const buildResult = await runCommand(
      process.execPath,
      ["scripts/build.mjs", "--base-url", CATALOG_BASE_URL, "--out", distDir],
      {
        cwd: ROOT,
        timeoutMs: 120_000,
      },
    );
    if (buildResult.code !== 0) {
      throw new Error(`Tavola build failed: ${buildResult.stderr.trim().slice(0, 300)}`);
    }
    const manifest = JSON.parse(await readFile(path.join(distDir, "package", "manifest.json"), "utf8"));
    const artifactName = `${manifest.id}-${manifest.version}.zip`;
    const artifactBytes = await readFile(path.join(distDir, artifactName));
    const artifactSha = sha256Hex(artifactBytes);

    const certs = await generateCertificates(path.join(workDir, "certs"));
    catalogServer = await startCatalogServer({ distDir, certs, artifactName });
    const lanIp = findLanIPv4();
    const port = await findFreePort();
    engineBase = `http://127.0.0.1:${port}`;
    const env = buildEngineEnv({
      workDir,
      port,
      proxyPort: catalogServer.proxyPort,
      caCert: certs.caCert,
      catalogUrl: CATALOG_URL,
      lanIp,
      modelHost,
      credentials,
      providerLocalUrlsEnabled: true,
    });
    env.HOST = "127.0.0.1";
    await mkdir(path.join(workDir, "data"), { recursive: true });
    engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets: redactionSecrets,
      logName: "eval-engine.log",
    });
    const health = await waitForHealth(engineBase, 90_000);

    const install = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
      method: "POST",
      body: {
        expectedVersion: manifest.version,
        expectedArtifactSha256: artifactSha,
        locale: "en",
      },
      timeoutMs: 60_000,
    });
    if (install.status !== 200 || install.json?.id !== PACKAGE_ID) {
      throw new Error(`Tavola install failed with HTTP ${install.status}.`);
    }
    await restartEngine(engineBase, engineProcess);
    const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
    const installed = installedResponse.json?.find((entry) => entry.id === PACKAGE_ID);
    if (!installed || installed.status !== "active" || installed.readiness !== "ready") {
      throw new Error("Tavola did not become active and ready after restart.");
    }
    const routeCheck = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
    if (routeCheck.status !== 200) {
      throw new Error(`Tavola route check failed with HTTP ${routeCheck.status}.`);
    }

    const connectionResponse = await apiFetch(engineBase, "/api/connections", {
      method: "POST",
      body: {
        name: connectionName,
        provider: "custom",
        baseUrl: modelBaseUrl,
        apiKey: modelApiKey,
        model: modelName,
        maxContext: 32768,
        treatAsLocalEndpoint: true,
      },
      timeoutMs: 30_000,
    });
    if (
      (connectionResponse.status !== 200 && connectionResponse.status !== 201) ||
      typeof connectionResponse.json?.id !== "string" ||
      !connectionResponse.json.id
    ) {
      throw new Error(`Connection create failed with HTTP ${connectionResponse.status}.`);
    }
    const connectionId = connectionResponse.json.id;
    const state = {
      engineUrl: engineBase,
      connectionId,
      connectionName,
      model: modelName,
      tavolaVersion: manifest.version,
      engineVersion: typeof health.version === "string" ? health.version : null,
      engineCommit: typeof health.commit === "string" ? health.commit : engineCommit,
      connectionMaxContext: 32768,
      workDir,
      stopFile: stopPath,
    };
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    console.log(
      JSON.stringify({
        ready: true,
        engineUrl: engineBase,
        connectionId,
        connectionName,
        model: modelName,
        stateFile: statePath,
      }),
    );

    while (!stopRequested) {
      if (existsSync(stopPath)) {
        stopRequested = true;
        break;
      }
      if (engineProcess.child.exitCode !== null) {
        throw new Error("The isolated Engine process exited before the stop request.");
      }
      await delay(500);
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    const stopResult = await stopEngine(engineProcess, engineBase).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    if (catalogServer) await catalogServer.close().catch(() => undefined);
    await writeFile(
      stoppedPath,
      `${JSON.stringify({ engineStopped: stopResult.stopped === true, healthUnreachable: stopResult.healthReachable === false })}\n`,
      "utf8",
    ).catch(() => undefined);
  }
}

await main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
process.exit();
