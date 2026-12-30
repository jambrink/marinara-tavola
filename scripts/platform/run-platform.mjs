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
import {
  checkRequiredAssertions,
  createAssertionRecorder,
  formatRequired,
  loadRequiredAssertions,
} from "./harness/assertions.mjs";
import {
  buildArtifactManifest,
  discoverEvidenceFiles,
  ensureFreshEvidenceDir,
  writeArtifactManifest,
  writeJsonAtomic,
} from "./harness/evidence.mjs";
import { captureFailureEvidence, createPageTails } from "./harness/failure.mjs";
import { createProgress, DEFAULT_STEP_TIMEOUT_MS, withWatchdog } from "./harness/progress.mjs";
import { summaryMarkdown } from "./harness/summary.mjs";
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

function stepTimeoutMs(stepId) {
  const fromEnv = Number(process.env.TAVOLA_PLATFORM_STEP_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return DEFAULT_STEP_TIMEOUT_MS;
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
  const evidenceDirExplicit = Boolean(process.env.TAVOLA_PLATFORM_EVIDENCE_DIR);
  const evidenceDir = path.resolve(
    process.env.TAVOLA_PLATFORM_EVIDENCE_DIR || path.join(workDir, "evidence"),
  );
  await mkdir(workDir, { recursive: true });
  // Refuse a non-empty explicitly supplied evidence directory. The runner
  // never deletes existing evidence; a fresh run needs a fresh directory.
  await ensureFreshEvidenceDir(evidenceDir, { explicit: evidenceDirExplicit });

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
  const sanitize = (value) => sanitizeText(value, replacements);

  const results = {
    schemaVersion: 1,
    generatedAt: startedAt,
    status: "failed",
    runState: "running",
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

  const progress = createProgress({ sanitize });
  const resultsPath = path.join(evidenceDir, "platform-results.json");
  const summaryPath = path.join(evidenceDir, "platform-summary.md");

  // Incremental persistence: after each step or phase, write the results file
  // atomically so a late failure or a killed process retains every completed
  // step and phase record.
  const persistResults = async () => {
    try {
      await writeJsonAtomic(resultsPath, results);
    } catch {
      // Persistence is best-effort during the run; the final write in the
      // cleanup block is authoritative.
    }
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
    pageTails: createPageTails(),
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
    progress,
    assertions: null,
    currentPhaseRecord: null,
    setWait(label) {
      progress.setWait(label);
    },
    api(apiPath, options) {
      return apiFetch(ctx.engineBase, apiPath, options);
    },
  };

  const workingTreeDistPath = path.join(ROOT, "dist");
  const workingTreeDistBefore = await directorySha256(workingTreeDistPath);
  results.outputIsolation = { workingTreeDistBeforeSha256: workingTreeDistBefore };
  let engineStatusBefore = "";
  let currentStep = null;

  // Runs one nested phase inside a step. Phase records carry their own id,
  // title, status, duration, and error, and are persisted incrementally so a
  // late failure retains every earlier phase result.
  ctx.phase = async (phaseId, phaseTitle, fn) => {
    const parent = ctx.currentPhaseRecord ?? currentStep;
    const phaseRecord = {
      id: phaseId,
      title: phaseTitle,
      status: "failed",
      durationMs: 0,
      error: null,
      phases: [],
    };
    if (parent) (parent.phases ??= []).push(phaseRecord);
    const previousPhaseRecord = ctx.currentPhaseRecord;
    ctx.currentPhaseRecord = phaseRecord;
    const label = `phase ${currentStep?.id ?? "?"}/${phaseId}`;
    const started = Date.now();
    progress.start(label);
    try {
      const result = await fn(ctx);
      phaseRecord.status = "passed";
      phaseRecord.durationMs = Date.now() - started;
      progress.pass(label, { durationMs: phaseRecord.durationMs });
      await persistResults();
      return result;
    } catch (error) {
      phaseRecord.status = "failed";
      phaseRecord.durationMs = Date.now() - started;
      phaseRecord.error = sanitize(error instanceof Error ? error.message : String(error));
      progress.fail(label, error, { durationMs: phaseRecord.durationMs });
      await persistResults();
      throw error;
    } finally {
      ctx.currentPhaseRecord = previousPhaseRecord;
    }
  };

  async function runStep(id, title, fn) {
    const started = Date.now();
    const stepRecord = {
      id,
      title,
      status: "failed",
      durationMs: 0,
      details: {},
      phases: [],
      assertions: null,
      error: null,
      failureEvidence: null,
    };
    results.steps.push(stepRecord);
    currentStep = stepRecord;
    const label = `step ${id}`;
    const recorder = createAssertionRecorder();
    ctx.assertions = recorder;
    ctx.currentPhaseRecord = null;
    progress.start(label);
    progress.setWait(title);
    const resolveAssertions = async () => {
      const manifest = await loadRequiredAssertions(id);
      const recorded = recorder.results();
      if (!manifest) {
        return {
          declared: false,
          ok: true,
          required: 0,
          passed: 0,
          missing: [],
          failed: [],
          notApplicable: [],
          disallowedNotApplicable: [],
          extra: recorded.map((entry) => entry.id),
        };
      }
      return checkRequiredAssertions(manifest, recorded);
    };
    try {
      const details = await withWatchdog(
        Promise.resolve().then(() => fn(ctx)),
        stepTimeoutMs(id),
        label,
      );
      const assertionCheck = await resolveAssertions();
      stepRecord.assertions = assertionCheck;
      if (!assertionCheck.ok) {
        const problems = [];
        if (assertionCheck.missing.length > 0) {
          problems.push(`missing required: ${assertionCheck.missing.join(", ")}`);
        }
        if (assertionCheck.failed.length > 0) {
          problems.push(`failed: ${assertionCheck.failed.join(", ")}`);
        }
        if (assertionCheck.disallowedNotApplicable.length > 0) {
          problems.push(`disallowed not_applicable: ${assertionCheck.disallowedNotApplicable.join(", ")}`);
        }
        throw new Error(`Required assertion check failed for step "${id}": ${problems.join("; ")}`);
      }
      stepRecord.status = "passed";
      stepRecord.details = details ?? {};
      stepRecord.durationMs = Date.now() - started;
      progress.pass(label, {
        durationMs: stepRecord.durationMs,
        required: formatRequired(assertionCheck),
      });
      await persistResults();
      return details;
    } catch (error) {
      stepRecord.status = "failed";
      stepRecord.durationMs = Date.now() - started;
      stepRecord.error = sanitize(error instanceof Error ? error.message : String(error));
      try {
        stepRecord.assertions = await resolveAssertions();
      } catch {
        // Keep the assertion record null when the manifest itself is broken.
      }
      try {
        stepRecord.failureEvidence = await captureFailureEvidence(ctx, {
          label,
          error,
          sanitize,
          tails: ctx.pageTails,
        });
      } catch {
        // Failure capture is best-effort; the original error is authoritative.
      }
      progress.fail(label, error, { durationMs: stepRecord.durationMs });
      await persistResults();
      throw error;
    } finally {
      ctx.assertions = null;
      ctx.currentPhaseRecord = null;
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
    progress.start("engine startup");
    progress.setWait("waiting for Engine health route");
    await waitForHealth(engineBase, 180_000, {
      engineProcess: ctx.engineProcess,
      logPath: ctx.engineProcess.logPath,
    });
    progress.pass("engine startup", { durationMs: Date.now() - engineStarted });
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
    results.runState = "completed";
  } catch (error) {
    results.status = "failed";
    results.runState = "failed";
    results.error = sanitize(error instanceof Error ? error.message : String(error));
    if (currentStep && currentStep.status !== "failed") currentStep.status = "failed";
  } finally {
    progress.stop();
    // Stop and discard any tracing on the shared context when the run did not
    // already save a failure trace. Successful runs carry no trace files.
    if (ctx.browserContext) {
      try {
        await ctx.browserContext.tracing.stop();
      } catch {
        // Already stopped (failure capture saved it) or never started.
      }
      await ctx.browserContext.close().catch(() => undefined);
    }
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
    const secrets = [
      { label: "basic_auth_username", value: credentials.username },
      { label: "basic_auth_password", value: credentials.password },
      { label: "scripted_provider_api_key", value: scriptedApiKey },
    ];
    const scanRoots = [
      { label: "evidence", dir: evidenceDir, skipNames: new Set() },
      { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
    ];
    // Discover the actual current-run evidence files (including nested
    // artifacts) instead of trusting only the paths steps reported.
    const discovered = await discoverEvidenceFiles(evidenceDir).catch(() => []);
    const evidenceFiles = new Set(["platform-results.json", "platform-summary.md"]);
    for (const entry of discovered) {
      if (entry.kind === "file") evidenceFiles.add(entry.path);
    }
    results.evidenceFiles = [...evidenceFiles].sort();
    await writeJsonAtomic(resultsPath, results);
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
    results.runState = results.status === "passed" ? "completed" : "failed";
    await writeJsonAtomic(resultsPath, results);
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    // Atomic artifact manifest with current-run file sizes and hashes. Written
    // on failed runs too, so a partial run still leaves a consistent record.
    try {
      const artifactManifest = await buildArtifactManifest(evidenceDir, {
        generatedAt: new Date().toISOString(),
        status: results.status,
      });
      await writeArtifactManifest(evidenceDir, artifactManifest);
    } catch {
      // The artifact manifest is best-effort; the results file is authoritative.
    }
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
