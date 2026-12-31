import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SAVE_VERSION } from "../../src/core/save-version.ts";
import { runBackupStep } from "./flows/backup.mjs";
import { runRollBandsStep } from "./flows/cp3-bands.mjs";
import { runCp4LinesStep } from "./flows/cp4-story-lines.mjs";
import { runCp6LookStep } from "./flows/cp6-look.mjs";
import { runCp6MotionStep } from "./flows/cp6-motion.mjs";
import { runCp6HintsStep } from "./flows/cp6-hints.mjs";
import { runCp6IntegrationsStep } from "./flows/cp6-integrations.mjs";
import { runCp7Step } from "./flows/cp7-art.mjs";
import { runCp8Step } from "./flows/cp8-art-generation.mjs";
import { runBeta9Step } from "./flows/due-knows.mjs";
import { runFastLayoutStep } from "./flows/fast-layout.mjs";
import { runFastReaderStep } from "./flows/fast-reader.mjs";
import { runFastSmokeStep } from "./flows/fast-smoke.mjs";
import { runHistoryStep } from "./flows/history.mjs";
import { runCatalogStep, runInstallStep } from "./flows/install.mjs";
import { runLookFollowStep } from "./flows/look-follow.mjs";
import { runReaderReturnStep } from "./flows/reader-return.mjs";
import { runResponsiveStep } from "./flows/responsive.mjs";
import { runSetupStep } from "./flows/setup.mjs";
import { runStoryStep } from "./flows/story.mjs";
import { runStoryEndStep } from "./flows/story-end.mjs";
import { runTouchFocusStep } from "./flows/touch-focus.mjs";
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
import { captureFailureEvidence, createBrowserRegistry, createPageTails } from "./harness/failure.mjs";
import {
  boundedJoin,
  createProgress,
  createStepWatchdog,
  DEFAULT_STEP_TIMEOUT_MS,
} from "./harness/progress.mjs";
import { parsePlatformTier, parseRequestedStepIds, resolveTierSteps } from "./harness/steps.mjs";
import { summaryMarkdown } from "./harness/summary.mjs";
import { scanForSecrets } from "./secrets-scan.mjs";
import { runWithCtx } from "./harness/ctx.mjs";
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

// Every flow that drives the installed package in a browser declares the
// minimal catalog/install preparation as its prerequisite, so a focused
// TAVOLA_PLATFORM_STEPS run on a fresh Engine resolves exactly that
// preparation once, then the selected flows, with no unrelated steps.
const INSTALLED_PREREQUISITES = ["catalog", "install"];

// Step flags drive tier resolution (harness/steps.mjs resolveTierSteps):
// - fastBase: the step belongs to the base fast scope that `test:platform:fast`
//   always runs (real catalog/install plus the three compact smokes).
// - fastOnly: the step never runs in a default full run; the fast tier or an
//   explicit TAVOLA_PLATFORM_STEPS selection names it.
const FLOW_STEPS = [
  {
    id: "catalog",
    title: "Catalog serves the built Tavola entry",
    run: runCatalogStep,
    requires: [],
    fastBase: true,
  },
  {
    id: "install",
    title: "Install, uninstall, and reinstall Tavola through the Engine API",
    run: runInstallStep,
    requires: ["catalog"],
    fastBase: true,
  },
  {
    id: "setup",
    title:
      "Browser Setup: Guided setup, Planning default, Records picker, Debug, Edit setup, Pitch review, stale New pitch, Pitch history, and draft save",
    run: runSetupStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "story",
    title:
      "Scripted provider: Pitch, Plan, opening phases, Ideas, Leads, Records failure, five-tier checks, and GM notes",
    run: runStoryStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "history",
    title:
      "Scripted provider: typed pitch, regenerate with a copied check, History GM prompt sizes, budgets, cuts, pitch history, and save points",
    run: runHistoryStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "backup",
    title: `Scripted provider: format ${SAVE_VERSION} backup export, format ${SAVE_VERSION - 1} and 0.3.0-beta.2 format 4 refusal, hidden import, remap, and play`,
    run: runBackupStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "beta9",
    title: "Scripted provider: World Due line, People knows list, and no-model corrections",
    run: runBeta9Step,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "finite_story",
    title: "Scripted provider: finite story end, chapter cards, Story Plan, and a new story",
    run: runStoryEndStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "reader_return",
    title: "Read state, lazy-loaded cross-chapter Find, safe Welcome back, and per-line drafts",
    run: runReaderReturnStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "roll_bands",
    title:
      "Deterministic roll-band fixture: four real Roll paths with computed styles, hit testing, clipboard, and Dark/Light rendering",
    run: runRollBandsStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "responsive",
    title:
      "Play at 390 CSS px and 200% text: shell fit, phone action bar, drawers, themes, and earlier-page navigation",
    run: runResponsiveStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "look_follow",
    title: "Hour colours and painting background follow the Turn at the reading line",
    run: runLookFollowStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "touch_focus",
    title: "Touch focus sites after branch and Turn the page in a real hasTouch phone context",
    run: runTouchFocusStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp4_lines",
    title: "CP4 story lines and bookmarks: Marked drawer, named lines, earlier-page branch",
    run: runCp4LinesStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp6_look",
    title: "CP6 Look preferences: play notes, theme/text/art choices, Ideas preference",
    run: runCp6LookStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp6_motion",
    title: "CP6 motion preference and staged instant reveal",
    run: runCp6MotionStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp6_hints",
    title: "CP6 hints: first-turn lifecycle, check-hint geometry, corrupt-storage recovery",
    run: runCp6HintsStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp6_integrations",
    title: "CP6 integrations: phone hints, two-tab sync, chapter pagination",
    run: runCp6IntegrationsStep,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp7_art",
    title: "CP7 art foundation, owner links, image fallback, Art Off, speaker faces, admin media",
    run: runCp7Step,
    requires: INSTALLED_PREREQUISITES,
  },
  {
    id: "cp8_art",
    title: "CP8 art generation: prompt review, portraits, place painting, discard and failure paths",
    run: runCp8Step,
    requires: INSTALLED_PREREQUISITES,
  },
  // Fast-tier compact smokes. They run in the fast tier base scope and stay
  // out of the default full run; the full tier already covers their behavior
  // with the deeper flows above. An explicit TAVOLA_PLATFORM_STEPS selection
  // can name them in either tier.
  {
    id: "fast_smoke",
    title:
      "Fast smoke: Setup draft with explicit connection, opening, Say and Do, one pending Roll, one correction, History view, backup round trip",
    run: runFastSmokeStep,
    requires: INSTALLED_PREREQUISITES,
    fastBase: true,
    fastOnly: true,
  },
  {
    id: "fast_layout",
    title:
      "Fast layout smoke: seeded Play at desktop, 390x700, and 200% text with overflow, drawer focus/inert, phone bar, and staged reveal",
    run: runFastLayoutStep,
    requires: INSTALLED_PREREQUISITES,
    fastBase: true,
    fastOnly: true,
  },
  {
    id: "fast_reader",
    title:
      "Fast reader smoke: unread Welcome back no-spoiler, one Find jump, one draft reload, one real storage-event sync",
    run: runFastReaderStep,
    requires: INSTALLED_PREREQUISITES,
    fastBase: true,
    fastOnly: true,
  },
];

// Reads the tier from the --tier flag or TAVOLA_PLATFORM_TIER. The flag wins.
// Empty means the full tier, so the historical `npm run test:platform`
// behavior is unchanged when no tier is given.
function resolveTier() {
  const flagIndex = process.argv.indexOf("--tier");
  const flagValue = flagIndex >= 0 ? process.argv[flagIndex + 1] : undefined;
  return parsePlatformTier(flagValue ?? process.env.TAVOLA_PLATFORM_TIER);
}

function selectedFlowSteps(tier) {
  const requested = parseRequestedStepIds(process.env.TAVOLA_PLATFORM_STEPS);
  return resolveTierSteps({ tier, requestedIds: requested, steps: FLOW_STEPS });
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
  const tier = resolveTier();
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  const workDir = path.resolve(
    process.env.TAVOLA_PLATFORM_WORK_DIR || path.join(os.tmpdir(), `tavola-platform-${Date.now()}`),
  );
  const evidenceDir = path.resolve(
    process.env.TAVOLA_PLATFORM_EVIDENCE_DIR || path.join(workDir, "evidence"),
  );
  await mkdir(workDir, { recursive: true });
  // Refuse any non-empty evidence directory, explicit or defaulted. The runner
  // never deletes existing evidence; a fresh run needs a fresh directory.
  await ensureFreshEvidenceDir(evidenceDir);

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
    tier,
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
  const browserRegistry = createBrowserRegistry();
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

  // Force-closes browser contexts and stops the Engine. Called by the watchdog
  // on timeout so an orphaned flow cannot keep using shared resources. This
  // kicks off async cleanup without awaiting; the bounded join in runStep
  // gives the orphaned flow time to hit closed resources and settle.
  const forceCloseResources = () => {
    browserRegistry.closeAll().catch(() => undefined);
    if (ctx.browser) ctx.browser.close().catch(() => undefined);
    stopEngine(ctx.engineProcess, ctx.engineBase).catch(() => undefined);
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
    browserRegistry,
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
  // title, status, duration, error, and failure evidence, and are persisted
  // incrementally so a late failure retains every earlier phase result.
  //
  // Failure evidence is captured at the point of phase failure — before
  // progress.fail pops the scope and before any context cleanup — so the
  // active wait label, DOM snapshot, tails, and trace identify the actual
  // failed phase.
  ctx.phase = async (phaseId, phaseTitle, fn) => {
    const parent = ctx.currentPhaseRecord ?? currentStep;
    const phaseRecord = {
      id: phaseId,
      title: phaseTitle,
      status: "failed",
      durationMs: 0,
      error: null,
      failureEvidence: null,
      phases: [],
    };
    if (parent) (parent.phases ??= []).push(phaseRecord);
    const previousPhaseRecord = ctx.currentPhaseRecord;
    ctx.currentPhaseRecord = phaseRecord;
    const label = `phase ${currentStep?.id ?? "?"}/${phaseId}`;
    const started = Date.now();
    progress.start(label);
    try {
      const result = await runWithCtx(ctx, () => fn(ctx));
      phaseRecord.status = "passed";
      phaseRecord.durationMs = Date.now() - started;
      progress.pass(label, { durationMs: phaseRecord.durationMs });
      await persistResults();
      return result;
    } catch (error) {
      phaseRecord.status = "failed";
      phaseRecord.durationMs = Date.now() - started;
      phaseRecord.error = sanitize(error instanceof Error ? error.message : String(error));
      // Capture failure evidence NOW, while the phase scope is still active on
      // the progress stack and contexts are still open.
      try {
        phaseRecord.failureEvidence = await captureFailureEvidence(ctx, {
          label,
          error,
          sanitize,
        });
      } catch {
        // Failure capture is best-effort; the original error is authoritative.
      }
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
        // A missing manifest fails the step. Every registered flow needs a
        // checked-in manifest; "not declared" is not a passing state.
        return {
          declared: false,
          ok: false,
          required: 0,
          passed: 0,
          missing: [],
          failed: [],
          notApplicable: [],
          disallowedNotApplicable: [],
          extra: recorded.map((entry) => entry.id),
          error: `No required-assertion manifest for flow "${id}". Add scripts/platform/harness/manifests/${id}.json with truthful required IDs.`,
        };
      }
      return checkRequiredAssertions(manifest, recorded);
    };
    const stepPromise = Promise.resolve().then(() => runWithCtx(ctx, () => fn(ctx)));
    const watchdog = createStepWatchdog({
      timeoutMs: stepTimeoutMs(id),
      label,
      onTimeout: forceCloseResources,
    });
    try {
      let details;
      if (watchdog.promise) {
        details = await Promise.race([stepPromise, watchdog.promise]);
      } else {
        details = await stepPromise;
      }
      watchdog.cancel();
      const assertionCheck = await resolveAssertions();
      stepRecord.assertions = assertionCheck;
      if (!assertionCheck.ok) {
        const problems = [];
        if (assertionCheck.error) problems.push(assertionCheck.error);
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
      watchdog.cancel();
      if (watchdog.fired) {
        // The watchdog force-closed resources. Give the orphaned flow a
        // bounded window to settle against closed resources before proceeding.
        const joinResult = await boundedJoin(stepPromise, 5000);
        if (joinResult === "timeout") {
          stepRecord.watchdogJoinTimedOut = true;
        }
      }
      stepRecord.status = "failed";
      stepRecord.durationMs = Date.now() - started;
      stepRecord.error = sanitize(error instanceof Error ? error.message : String(error));
      try {
        stepRecord.assertions = await resolveAssertions();
      } catch {
        // Keep the assertion record null when the manifest itself is broken.
      }
      // Capture step-level failure evidence only when no phase already captured
      // it. A phase-level capture is more precise (it identifies the exact
      // failed phase); a step-level capture fills in for failures outside any
      // phase.
      const phaseAlreadyCaptured = (stepRecord.phases ?? []).some((phase) => phase.failureEvidence != null);
      if (!phaseAlreadyCaptured) {
        try {
          stepRecord.failureEvidence = await captureFailureEvidence(ctx, {
            label,
            error,
            sanitize,
          });
        } catch {
          // Failure capture is best-effort; the original error is authoritative.
        }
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

    for (const step of selectedFlowSteps(tier)) {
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
    // Discard traces on all registered contexts for successful runs. Failure
    // captures already saved their traces; discardTraces is a no-op for those.
    await browserRegistry.discardTraces().catch(() => undefined);
    await browserRegistry.closeAll().catch(() => undefined);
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

    // --- Final evidence writes, ordered for consistency ---
    //
    // 1. Write results + summary (secrets scan still pending).
    // 2. Discover actual evidence files and update results.evidenceFiles.
    // 3. Write results + summary again with the discovered file list.
    // 4. Run the secrets scan over the complete evidence set.
    // 5. Record scan results, write final results + summary.
    // 6. Build and write the atomic artifact manifest. This MUST succeed; a
    //    green run without its manifest is a failed run.
    // 7. Re-scan after the manifest write to confirm the final file set is
    //    clean. The manifest contains only paths, sizes, and hashes, so it
    //    cannot introduce new secret values.

    const secrets = [
      { label: "basic_auth_username", value: credentials.username },
      { label: "basic_auth_password", value: credentials.password },
      { label: "scripted_provider_api_key", value: scriptedApiKey },
    ];
    const scanRoots = [
      { label: "evidence", dir: evidenceDir, skipNames: new Set() },
      { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
    ];

    // Step 1-3: write results/summary, discover files, rewrite with the list.
    await writeJsonAtomic(resultsPath, results);
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    const discovered = await discoverEvidenceFiles(evidenceDir).catch(() => []);
    const evidenceFiles = new Set(["platform-results.json", "platform-summary.md"]);
    for (const entry of discovered) {
      if (entry.kind === "file") evidenceFiles.add(entry.path);
    }
    results.evidenceFiles = [...evidenceFiles].sort();
    await writeJsonAtomic(resultsPath, results);
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");

    // Step 4-5: secrets scan, record results, final write.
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

    // Step 6: atomic artifact manifest. Failure here fails the run.
    try {
      const artifactManifest = await buildArtifactManifest(evidenceDir, {
        generatedAt: new Date().toISOString(),
        status: results.status,
        tier: results.tier,
      });
      await writeArtifactManifest(evidenceDir, artifactManifest);
    } catch (error) {
      results.status = "failed";
      results.runState = "failed";
      results.artifactManifestError = sanitize(error instanceof Error ? error.message : String(error));
      await writeJsonAtomic(resultsPath, results).catch(() => undefined);
      await writeFile(summaryPath, summaryMarkdown(results), "utf8").catch(() => undefined);
    }

    // Step 7: confirm the final file set (now including the artifact manifest)
    // is clean. Binary trace ZIPs are handled by the scanner's raw-byte search
    // for long secrets; they are not decoded as text.
    if (results.status === "passed") {
      const finalScan = await scanForSecrets({ roots: scanRoots, secrets }).catch(() => null);
      if (finalScan && !finalScan.passed) {
        results.status = "failed";
        results.runState = "failed";
        results.finalScanFailures = finalScan.failures;
        await writeJsonAtomic(resultsPath, results).catch(() => undefined);
      }
    }
  }
  if (results.status !== "passed") process.exitCode = 1;
  console.log(
    `Platform proof (${results.tier} tier) ${results.status}. Steps passed: ${results.steps.filter((step) => step.status === "passed").length}/${results.steps.length}. Evidence: ${path.relative(process.cwd(), evidenceDir) || "."}`,
  );
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
