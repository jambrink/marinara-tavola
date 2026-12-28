import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SAVE_VERSION } from "../../src/core/save-version.ts";
import { runBackupStep } from "./flows/backup.mjs";
import { runBeta9Step } from "./flows/due-knows.mjs";
import { runHistoryStep } from "./flows/history.mjs";
import { runCatalogStep, runInstallStep } from "./flows/install.mjs";
import { runReaderReturnStep } from "./flows/reader-return.mjs";
import { runResponsiveStep } from "./flows/responsive.mjs";
import { runSetupStep } from "./flows/setup.mjs";
import { runStoryStep } from "./flows/story.mjs";
import { runStoryEndStep } from "./flows/story-end.mjs";
import { scanForSecrets } from "./secrets-scan.mjs";
import {
  apiFetch,
  auditTlsVerificationEnv,
  buildEngineEnv,
  CATALOG_BASE_URL,
  CATALOG_URL,
  createEngineProcess,
  findFreePort,
  generateCertificates,
  jsonPretty,
  PACKAGE_ID,
  PINNED_ENGINE_COMMIT,
  platformBuildDir,
  precheckIsolatedEngine,
  randomCredential,
  readGitStatus,
  runCommand,
  sha256Hex,
  startCatalogServer,
  stopEngine,
  TEST_HOSTNAME,
  waitForHealth,
} from "./support.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const FLOW_STEPS = [
  { id: "catalog", title: "Catalog serves the built Tavola entry", run: runCatalogStep },
  {
    id: "install",
    title: "Install, uninstall, and reinstall Tavola through the Engine API",
    run: runInstallStep,
  },
  {
    id: "setup",
    title:
      "Browser Setup: Guided setup, Planning default, Records picker, Debug, Edit setup, Pitch review, stale New pitch, Pitch history, and draft save",
    run: runSetupStep,
  },
  {
    id: "story",
    title:
      "Scripted provider: Pitch, Plan, opening phases, Ideas, Leads, Records failure, five-tier checks, and GM notes",
    run: runStoryStep,
  },
  {
    id: "history",
    title:
      "Scripted provider: typed pitch, regenerate with a copied check, History GM prompt sizes, budgets, cuts, pitch history, and save points",
    run: runHistoryStep,
  },
  {
    id: "backup",
    title: `Scripted provider: format ${SAVE_VERSION} backup export, format ${SAVE_VERSION - 1} and 0.3.0-beta.2 format 4 refusal, hidden import, remap, and play`,
    run: runBackupStep,
  },
  {
    id: "beta9",
    title: "Scripted provider: World Due line, People knows list, and no-model corrections",
    run: runBeta9Step,
  },
  {
    id: "finite_story",
    title: "Scripted provider: finite story end, chapter cards, Story Plan, and a new story",
    run: runStoryEndStep,
  },
  {
    id: "reader_return",
    title: "Read state, lazy-loaded cross-chapter Find, safe Welcome back, and per-line drafts",
    run: runReaderReturnStep,
  },
  {
    id: "responsive",
    title:
      "Play at 390 CSS px and 200% text, stored roll bands, and CP4 bookmarks, Marked, named lines, and earlier-page branch",
    run: runResponsiveStep,
  },
];

function selectedFlowSteps() {
  const requested = (process.env.TAVOLA_PLATFORM_STEPS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (requested.length === 0) return FLOW_STEPS;
  const wanted = new Set(requested);
  const known = new Set(FLOW_STEPS.map((step) => step.id));
  const unknown = [...wanted].filter((id) => !known.has(id));
  if (unknown.length > 0) throw new Error(`Unknown platform steps: ${unknown.join(", ")}`);
  return FLOW_STEPS.filter((step) => wanted.has(step.id));
}

function summaryMarkdown(results) {
  const lines = ["# Tavola platform proof", "", `Status: ${results.status}.`, "", "## Environment", ""];
  const capabilityApi = results.engine.capabilityApi;
  const capabilityText =
    capabilityApi && typeof capabilityApi === "object"
      ? `${capabilityApi.major}.${capabilityApi.minor}`
      : (capabilityApi ?? "unknown");
  lines.push(`- Engine commit: ${results.engine.commit ?? "unknown"}`);
  lines.push(`- Engine version: ${results.engine.version ?? "unknown"}`);
  lines.push(`- Capability API: ${capabilityText}`);
  lines.push(`- Tavola version: ${results.tavola.version ?? "unknown"}`);
  lines.push(`- Artifact SHA-256: ${results.tavola.artifactSha256 ?? "unknown"}`);
  lines.push(`- Artifact bytes: ${results.tavola.artifactBytes ?? "unknown"}`);
  lines.push("", "## Steps", "");
  results.steps.forEach((step, index) => {
    lines.push(`### ${index + 1}. ${step.id}`, "");
    lines.push(`- Title: ${step.title}`);
    lines.push(`- Status: ${step.status}`);
    lines.push(`- Duration: ${step.durationMs} ms`);
    if (step.details?.summary) lines.push(`- Result: ${step.details.summary}`);
    if (step.details?.error) lines.push(`- Error: ${step.details.error}`);
    const screenshots = step.details?.screenshots ?? [];
    if (screenshots.length > 0) lines.push(`- Screenshots: ${screenshots.join(", ")}`);
    lines.push("");
  });
  lines.push("## Cleanup", "");
  for (const [key, value] of Object.entries(results.cleanup)) {
    lines.push(`- ${key}: ${value}`);
  }
  lines.push("");
  lines.push("## Evidence files", "");
  for (const file of results.evidenceFiles) {
    lines.push(`- ${file}`);
  }
  return `${lines.join("\n")}\n`;
}

async function directorySha256(directory) {
  const files = [];
  const walk = async (current, prefix) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) files.push(relative);
    }
    return true;
  };
  if (!(await walk(directory, ""))) return null;
  files.sort();
  const hash = createHash("sha256");
  for (const relative of files) {
    hash.update(relative);
    hash.update("\0");
    hash.update(await readFile(path.join(directory, ...relative.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function sanitizeText(text, replacements) {
  let output = String(text);
  for (const [label, value] of replacements) {
    if (!value) continue;
    output = output.split(value).join(label);
  }
  return output;
}

async function main() {
  const startedAt = new Date().toISOString();
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  const workDir = path.resolve(
    process.env.TAVOLA_PLATFORM_WORK_DIR || path.join(os.tmpdir(), `tavola-platform-${Date.now()}`),
  );
  const evidenceDir = path.resolve(
    process.env.TAVOLA_PLATFORM_EVIDENCE_DIR || path.join(workDir, "evidence"),
  );
  await mkdir(workDir, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });

  const credentials = {
    username: randomCredential(6, "tavola-"),
    password: randomCredential(24),
  };
  const scriptedApiKey = randomCredential(12, "tavola-scripted-key-");
  const redactionSecrets = [credentials.username, credentials.password, scriptedApiKey].filter(Boolean);
  const replacements = [
    ["<work-dir>", workDir],
    ["<engine-dir>", engineDir],
    ["<repo>", ROOT],
    ["<basic-auth-user>", credentials.username],
    ["<basic-auth-password>", credentials.password],
    ["<scripted-api-key>", scriptedApiKey],
  ];

  const results = {
    schemaVersion: 1,
    generatedAt: startedAt,
    status: "failed",
    engine: { commit: null, version: null, capabilityApi: null },
    tavola: {
      id: PACKAGE_ID,
      version: null,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: null,
      artifactSha256: null,
      artifactBytes: null,
    },
    outputIsolation: {},
    preparation: {},
    steps: [],
    secretsScan: { status: "pending" },
    cleanup: {},
    evidenceFiles: [],
  };

  const ctx = {
    root: ROOT,
    engineDir,
    workDir,
    evidenceDir,
    engineBase: null,
    engineProcess: null,
    engineEnv: null,
    catalogServer: null,
    browser: null,
    browserContext: null,
    page: null,
    browserChannel: null,
    browserLabel: null,
    browserVersion: null,
    credentials,
    scriptedApiKey,
    redactionSecrets,
    scriptedProvider: null,
    scriptedConnection: null,
    storedDocumentsDir: path.join(workDir, "data", "storage", "tables", "capability_documents"),
    results,
    flowResults: {},
    manifest: null,
    artifactName: null,
    artifactSha: null,
    artifactBytes: null,
    api(apiPath, options) {
      return apiFetch(ctx.engineBase, apiPath, options);
    },
  };

  const workingTreeDistPath = path.join(ROOT, "dist");
  const workingTreeDistBefore = await directorySha256(workingTreeDistPath);
  results.outputIsolation = { workingTreeDistBeforeSha256: workingTreeDistBefore };
  let engineStatusBefore = "";
  let currentStep = null;

  async function runStep(id, title, fn) {
    const started = Date.now();
    currentStep = { id, title, status: "failed", durationMs: 0, details: {} };
    results.steps.push(currentStep);
    try {
      const details = (await fn(ctx)) ?? {};
      currentStep.status = "passed";
      currentStep.details = details;
      currentStep.durationMs = Date.now() - started;
      return details;
    } catch (error) {
      currentStep.status = "failed";
      currentStep.details = {
        error: sanitizeText(error instanceof Error ? error.message : String(error), replacements),
      };
      currentStep.durationMs = Date.now() - started;
      throw error;
    }
  }

  try {
    if (!engineDir) {
      throw new Error(`Set TAVOLA_ENGINE_DIR to a built Engine checkout at commit ${PINNED_ENGINE_COMMIT}.`);
    }
    const prepStarted = Date.now();
    const { commit: engineCommit, statusBefore } = precheckIsolatedEngine(engineDir, {
      missingDirMessage: "TAVOLA_ENGINE_DIR does not exist.",
      notBuiltMessage:
        "The Engine checkout is not built. Run corepack pnpm install --frozen-lockfile and corepack pnpm build in the Engine directory.",
      headMismatchMessage: (commit) =>
        `Engine HEAD is ${commit}; expected pinned commit ${PINNED_ENGINE_COMMIT}.`,
    });
    engineStatusBefore = statusBefore;
    const engineMetaScript = `const m = await import(${JSON.stringify(
      pathToFileURL(path.join(engineDir, "packages", "shared", "dist", "index.js")).href,
    )}); console.log(JSON.stringify({ version: m.APP_VERSION, capabilityApi: m.supportedCapabilityApi }));`;
    const metaResult = await runCommand(process.execPath, ["--input-type=module", "-e", engineMetaScript], {
      cwd: engineDir,
      env: {
        ...process.env,
        DATA_DIR: path.join(workDir, "meta-data"),
        MARINARA_ENV_FILE: path.join(workDir, "meta-data", ".env"),
      },
      timeoutMs: 30_000,
    });
    if (metaResult.code !== 0) {
      throw new Error("Could not read Engine version and Capability API from its built shared package.");
    }
    const engineMeta = JSON.parse(metaResult.stdout.trim().split(/\r?\n/u).pop());
    results.engine = {
      commit: engineCommit,
      version: engineMeta.version,
      capabilityApi: engineMeta.capabilityApi,
      cleanBefore: engineStatusBefore === "",
    };

    const currentDistDir = platformBuildDir(workDir, "current");
    const buildResult = await runCommand(
      process.execPath,
      ["scripts/build.mjs", "--base-url", CATALOG_BASE_URL, "--out", currentDistDir],
      { cwd: ROOT, timeoutMs: 120_000 },
    );
    if (buildResult.code !== 0) {
      throw new Error(`Tavola build failed: ${buildResult.stderr.trim().slice(0, 400)}`);
    }
    const workingTreeDistAfterBuilds = await directorySha256(workingTreeDistPath);
    assert.equal(
      workingTreeDistAfterBuilds,
      workingTreeDistBefore,
      "platform builds must not change the working tree dist directory",
    );
    results.outputIsolation = {
      ...results.outputIsolation,
      workingTreeDistAfterBuildsSha256: workingTreeDistAfterBuilds,
      workingTreeDistUnchangedByBuilds: true,
    };
    const catalogBytes = await readFile(path.join(currentDistDir, "catalog.json"));
    const builtCatalog = JSON.parse(catalogBytes.toString("utf8"));
    const manifest = JSON.parse(
      await readFile(path.join(currentDistDir, "package", "manifest.json"), "utf8"),
    );
    const entry = builtCatalog.packages?.find((candidate) => candidate?.manifest?.id === PACKAGE_ID);
    if (!entry) throw new Error("The built catalog has no tavola entry.");
    const artifactName = `${manifest.id}-${manifest.version}.zip`;
    const artifactBytes = await readFile(path.join(currentDistDir, artifactName));
    const artifactSha = sha256Hex(artifactBytes);
    assert.equal(entry.artifact.url, `${CATALOG_BASE_URL}/${artifactName}`, "catalog artifact URL");
    assert.equal(entry.artifact.sha256, artifactSha, "catalog artifact sha256");
    assert.equal(entry.artifact.bytes, artifactBytes.length, "catalog artifact byte length");
    ctx.manifest = manifest;
    ctx.artifactName = artifactName;
    ctx.artifactSha = artifactSha;
    ctx.artifactBytes = artifactBytes.length;
    results.tavola = {
      id: manifest.id,
      version: manifest.version,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: entry.artifact.url,
      artifactSha256: artifactSha,
      artifactBytes: artifactBytes.length,
      platformBuiltZipSha256: artifactSha,
      manifestCapabilityApi: manifest.capabilityApi,
    };

    const certs = await generateCertificates(path.join(workDir, "certs"));
    ctx.catalogServer = await startCatalogServer({ distDir: currentDistDir, certs, artifactName });
    const port = await findFreePort();
    const engineBase = `http://127.0.0.1:${port}`;
    ctx.engineBase = engineBase;
    const env = buildEngineEnv({
      workDir,
      port,
      proxyPort: ctx.catalogServer.proxyPort,
      caCert: certs.caCert,
      catalogUrl: CATALOG_URL,
      lanIp: null,
      modelHost: null,
      credentials,
      providerLocalUrlsEnabled: true,
    });
    ctx.engineEnv = env;
    const tlsAudit = auditTlsVerificationEnv(env, certs.caCert);
    if (!tlsAudit.ok) {
      throw new Error(`TLS verification environment audit failed: ${tlsAudit.problems.join("; ")}`);
    }
    await mkdir(path.join(workDir, "data"), { recursive: true });
    const engineStarted = Date.now();
    ctx.engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets: redactionSecrets,
    });
    // The first Engine start after a fresh checkout or boot loads the server
    // modules cold before it logs or listens. Wait on the process and the
    // health route together; an exited Engine fails fast with its log tail.
    await waitForHealth(engineBase, 180_000, {
      engineProcess: ctx.engineProcess,
      logPath: ctx.engineProcess.logPath,
    });
    results.preparation = {
      durationMs: Date.now() - prepStarted,
      engineStartupMs: Date.now() - engineStarted,
      testHost: TEST_HOSTNAME,
      tlsVerification: "enabled; test CA trusted with NODE_EXTRA_CA_CERTS",
      envProxy: "NODE_USE_ENV_PROXY=1 with HTTPS_PROXY to the local CONNECT proxy",
    };

    for (const step of selectedFlowSteps()) {
      ctx.flowResults[step.id] = await runStep(step.id, step.title, step.run);
    }
    currentStep = null;
    results.status = "passed";
  } catch (error) {
    results.status = "failed";
    results.error = sanitizeText(error instanceof Error ? error.message : String(error), replacements);
    if (currentStep && currentStep.status !== "failed") currentStep.status = "failed";
  } finally {
    if (ctx.browserContext) await ctx.browserContext.close().catch(() => undefined);
    if (ctx.browser) await ctx.browser.close().catch(() => undefined);
    const stopResult = await stopEngine(ctx.engineProcess, ctx.engineBase).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    let catalogServerClosed = true;
    if (ctx.catalogServer) {
      try {
        catalogServerClosed = (await ctx.catalogServer.close()) === true;
      } catch {
        catalogServerClosed = false;
      }
    }
    let scriptedProviderClosed = true;
    if (ctx.scriptedProvider) {
      try {
        scriptedProviderClosed = (await ctx.scriptedProvider.close()) === true;
      } catch {
        scriptedProviderClosed = false;
      }
    }
    let engineStatusAfter = "";
    let statusReadError = null;
    if (engineDir && existsSync(engineDir)) {
      try {
        engineStatusAfter = readGitStatus(engineDir);
      } catch (error) {
        statusReadError = error instanceof Error ? error.message : String(error);
      }
    }
    results.cleanup = {
      engineStopped: stopResult.stopped === true,
      healthUnreachable: stopResult.healthReachable === false,
      serversClosed: catalogServerClosed && scriptedProviderClosed,
      catalogServerClosed,
      scriptedProviderClosed,
      engineStatusClean: engineStatusAfter === "" && !statusReadError,
      engineStatusUnchanged: engineStatusAfter === engineStatusBefore,
    };
    if (results.status === "passed") {
      const cleanupOk =
        results.cleanup.engineStopped &&
        results.cleanup.healthUnreachable &&
        results.cleanup.serversClosed &&
        results.cleanup.engineStatusClean &&
        results.cleanup.engineStatusUnchanged;
      if (!cleanupOk) results.status = "failed";
    }
    const workingTreeDistAfterRun = await directorySha256(workingTreeDistPath);
    results.outputIsolation = {
      ...results.outputIsolation,
      workingTreeDistAfterRunSha256: workingTreeDistAfterRun,
      workingTreeDistUnchangedByRun: workingTreeDistAfterRun === workingTreeDistBefore,
    };
    if (results.status === "passed" && !results.outputIsolation.workingTreeDistUnchangedByRun) {
      results.status = "failed";
    }
    const evidenceFiles = new Set(["platform-results.json", "platform-summary.md"]);
    for (const step of results.steps) {
      for (const name of [...(step.details?.screenshots ?? []), ...(step.details?.evidenceFiles ?? [])]) {
        evidenceFiles.add(name);
      }
    }
    results.evidenceFiles = [...evidenceFiles];
    const resultsPath = path.join(evidenceDir, "platform-results.json");
    const summaryPath = path.join(evidenceDir, "platform-summary.md");
    const secrets = [
      { label: "basic_auth_username", value: credentials.username },
      { label: "basic_auth_password", value: credentials.password },
      { label: "scripted_provider_api_key", value: scriptedApiKey },
    ];
    const scanRoots = [
      { label: "evidence", dir: evidenceDir, skipNames: new Set() },
      { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
    ];
    await writeFile(resultsPath, jsonPretty(results), "utf8");
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    const scanStarted = Date.now();
    const scan = await scanForSecrets({ roots: scanRoots, secrets });
    results.steps.push({
      id: "secrets_scan",
      title: "Secret scan of platform evidence and repository files",
      status: scan.passed ? "passed" : "failed",
      durationMs: Date.now() - scanStarted,
      details: {
        passed: scan.passed,
        scope: "platform evidence directory and repository files",
        scannedFiles: scan.scannedFiles,
        failures: scan.failures,
        secretsChecked: secrets.map((entry) => entry.label),
        method: scan.method,
      },
    });
    results.secretsScan = {
      passed: scan.passed,
      scope: "platform evidence directory and repository files",
      scannedFiles: scan.scannedFiles,
      failures: scan.failures,
      secretsChecked: secrets.map((entry) => entry.label),
      method: scan.method,
    };
    if (!scan.passed) results.status = "failed";
    await writeFile(resultsPath, jsonPretty(results), "utf8");
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
  }
  if (results.status !== "passed") process.exitCode = 1;
  console.log(
    `Platform proof ${results.status}. Steps passed: ${results.steps.filter((step) => step.status === "passed").length}/${results.steps.length}. Evidence: ${path.relative(process.cwd(), evidenceDir) || "."}`,
  );
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
