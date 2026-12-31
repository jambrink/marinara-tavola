import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
  buildLaneChildEnv,
  DEFAULT_LANE_COUNT,
  lanePortRange,
  mergeLaneResults,
  parseLaneCredentials,
  partitionStepsIntoLanes,
} from "./harness/lanes.mjs";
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
  // A lane child reads its step selection from TAVOLA_PLATFORM_LANE_STEPS
  // (set by the parent orchestrator). This bypasses tier resolution: the
  // parent already resolved the full-tier step list and partitioned it.
  const laneSteps = process.env.TAVOLA_PLATFORM_LANE_STEPS;
  if (laneSteps) {
    const requested = parseRequestedStepIds(laneSteps);
    return resolveTierSteps({ tier: "full", requestedIds: requested, steps: FLOW_STEPS });
  }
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

async function runSingleProcess() {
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

  // A lane child receives its credentials from the parent orchestrator through
  // TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON. The parent generates them so it can
  // scan the merged evidence for every lane's secrets. A serial run generates
  // its own.
  const laneId = process.env.TAVOLA_PLATFORM_LANE_ID ?? null;
  const laneCredentials = parseLaneCredentials(process.env.TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON);
  const credentials = laneCredentials
    ? { username: laneCredentials.username, password: laneCredentials.password }
    : {
        username: randomCredential(6, "tavola-"),
        password: randomCredential(24),
      };
  const scriptedApiKey = laneCredentials
    ? laneCredentials.scriptedApiKey
    : randomCredential(12, "tavola-scripted-key-");

  // The parent orchestrator prefixes lane child stdout with the lane id when
  // it captures the child's pipes, so the child does not prefix its own
  // console output. A serial run (no lane id) prints unchanged.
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
    ...(laneId ? { laneId } : {}),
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
    currentStepRecord: null,
    // Set by captureFlowFailure when a flow captures failure evidence inside
    // its own catch, before its finally closes its contexts. Reset per step.
    flowFailureCaptured: false,
    flowFailureEvidence: null,
    sanitize,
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
      // the progress stack and contexts are still open. When the flow already
      // captured evidence inside its own catch (before its finally closed its
      // contexts), reuse that evidence instead of recapturing closed pages.
      try {
        phaseRecord.failureEvidence = ctx.flowFailureCaptured
          ? (ctx.flowFailureEvidence ?? null)
          : await captureFailureEvidence(ctx, {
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
    ctx.currentStepRecord = stepRecord;
    ctx.flowFailureCaptured = false;
    ctx.flowFailureEvidence = null;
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
      // phase. When the flow captured evidence inside its own catch (before
      // its finally closed its contexts), reuse that evidence: capturing now
      // would only see closed pages.
      const phaseAlreadyCaptured = (stepRecord.phases ?? []).some((phase) => phase.failureEvidence != null);
      if (!phaseAlreadyCaptured) {
        if (ctx.flowFailureCaptured) {
          stepRecord.failureEvidence = ctx.flowFailureEvidence ?? null;
        } else {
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
      }
      progress.fail(label, error, { durationMs: stepRecord.durationMs });
      await persistResults();
      throw error;
    } finally {
      ctx.assertions = null;
      ctx.currentPhaseRecord = null;
      ctx.currentStepRecord = null;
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
    // A lane child probes only its own disjoint sub-range (set by the parent
    // through TAVOLA_PLATFORM_PORT_MIN/MAX), so two lanes never choose the
    // same port. A serial run uses the full registered range.
    const portMinRaw = process.env.TAVOLA_PLATFORM_PORT_MIN;
    const portMaxRaw = process.env.TAVOLA_PLATFORM_PORT_MAX;
    const portMin = portMinRaw ? Number(portMinRaw) : undefined;
    const portMax = portMaxRaw ? Number(portMaxRaw) : undefined;
    const port = await findFreePort("127.0.0.1", portMin, portMax);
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
    // 6. Re-scan to confirm the final file set is clean. The manifest is not
    //    written yet; it contains only paths, sizes, and hashes, so it cannot
    //    introduce new secret values.
    // 7. Build and write the atomic artifact manifest LAST, so it always
    //    reflects the final state of every other file. This MUST succeed; a
    //    green run without its manifest is a failed run.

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

    // Step 6: confirm the final file set is clean before the manifest write.
    // Binary trace ZIPs are handled by the scanner's raw-byte search for long
    // secrets; they are not decoded as text. The manifest is written after
    // this scan (step 7) and contains only paths, sizes, and hashes.
    if (results.status === "passed") {
      const finalScan = await scanForSecrets({ roots: scanRoots, secrets }).catch(() => null);
      if (finalScan && !finalScan.passed) {
        results.status = "failed";
        results.runState = "failed";
        results.finalScanFailures = finalScan.failures;
        await writeJsonAtomic(resultsPath, results).catch(() => undefined);
        await writeFile(summaryPath, summaryMarkdown(results), "utf8").catch(() => undefined);
      }
    }

    // Step 7: atomic artifact manifest, written last so it always reflects
    // the final state of every other file. Failure here fails the run.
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
  }
  if (results.status !== "passed") process.exitCode = 1;
  console.log(
    `Platform proof (${results.tier} tier) ${results.status}. Steps passed: ${results.steps.filter((step) => step.status === "passed").length}/${results.steps.length}. Evidence: ${path.relative(process.cwd(), evidenceDir) || "."}`,
  );
}

// --- Parent orchestrator for parallel full-tier runs ---
//
// When the full tier runs with no TAVOLA_PLATFORM_STEPS selection and no lane
// id (TAVOLA_PLATFORM_LANE_ID unset), the runner acts as a parent orchestrator
// instead of running steps itself. It partitions the full step list into
// isolated lanes, spawns one child process per lane (each a normal runner
// invocation with lane-scoped env), waits for all lanes, merges their step
// records into canonical order, and writes the parent results, summary, and
// artifact manifest.
//
// Each lane child gets its own work directory, evidence subdirectory, Engine
// port sub-range, DATA_DIR, credentials, browser, scripted provider, and
// catalog server. The Engine checkout is read-only and shared. Nothing mutable
// is shared between lanes.
//
// Focused runs (TAVOLA_PLATFORM_STEPS set), fast-tier runs, and lane children
// (TAVOLA_PLATFORM_LANE_ID set) all use the serial single-process path.

// Estimated per-step seconds from accepted focused-run timings. Used only
// for lane balance; actual durations are measured and recorded per lane.
const RANK6_ESTIMATED_SECONDS = {
  catalog: 0.03,
  install: 27,
  setup: 41.4,
  story: 119.6,
  history: 25.2,
  backup: 36.8,
  beta9: 23.9,
  finite_story: 71.4,
  reader_return: 89.1,
  roll_bands: 23.9,
  responsive: 46.5,
  look_follow: 22.6,
  touch_focus: 12,
  cp4_lines: 23.0,
  cp6_look: 51.2,
  cp6_motion: 64.1,
  cp6_hints: 44.1,
  cp6_integrations: 73.1,
  cp7_art: 128.0,
  cp8_art: 82.5,
};

async function runParentOrchestrator() {
  const startedAt = new Date().toISOString();
  const wallStarted = Date.now();
  const tier = resolveTier();
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  if (!engineDir) {
    throw new Error(`Set TAVOLA_ENGINE_DIR to a built Engine checkout at commit ${PINNED_ENGINE_COMMIT}.`);
  }
  const workDir = path.resolve(
    process.env.TAVOLA_PLATFORM_WORK_DIR || path.join(os.tmpdir(), `tavola-platform-${Date.now()}`),
  );
  const evidenceDir = path.resolve(
    process.env.TAVOLA_PLATFORM_EVIDENCE_DIR || path.join(workDir, "evidence"),
  );
  await mkdir(workDir, { recursive: true });
  await ensureFreshEvidenceDir(evidenceDir);

  // Resolve the full step list (no selection, so every non-fastOnly step).
  const allSteps = selectedFlowSteps(tier);
  const stepIds = allSteps.map((step) => step.id);
  const laneCount = Math.max(1, Number(process.env.TAVOLA_PLATFORM_LANE_COUNT) || DEFAULT_LANE_COUNT);
  const partitions = partitionStepsIntoLanes(stepIds, laneCount, {
    estimatedSeconds: RANK6_ESTIMATED_SECONDS,
  });
  // Drop empty lanes (more lanes than steps).
  const activeLanes = partitions.filter((lane) => lane.stepIds.length > 0);

  console.log(`Platform proof (full tier): ${stepIds.length} steps in ${activeLanes.length} isolated lanes.`);
  for (const lane of activeLanes) {
    console.log(`  lane-${lane.laneIndex}: ${lane.stepIds.join(", ")}`);
  }

  // Precheck the Engine checkout once in the parent. Lane children repeat the
  // precheck against their own process; the parent check fails fast on a wrong
  // HEAD or missing build before spawning any child.
  const { statusBefore: engineStatusBefore } = precheckIsolatedEngine(engineDir, {
    missingDirMessage: "TAVOLA_ENGINE_DIR does not exist.",
    notBuiltMessage:
      "The Engine checkout is not built. Run corepack pnpm install --frozen-lockfile and corepack pnpm build in the Engine directory.",
    headMismatchMessage: (commit) =>
      `Engine HEAD is ${commit}; expected pinned commit ${PINNED_ENGINE_COMMIT}.`,
  });

  const workingTreeDistPath = path.join(ROOT, "dist");
  const workingTreeDistBefore = await directorySha256(workingTreeDistPath);

  // Generate distinct credentials per lane. The parent keeps them all for the
  // final secrets scan over the merged evidence.
  const allSecrets = [];
  // Clean parent-only variables from the base env so children do not inherit
  // them. buildLaneChildEnv then sets the lane-specific values.
  const baseEnv = { ...process.env };
  for (const key of [
    "TAVOLA_PLATFORM_STEPS",
    "TAVOLA_PLATFORM_LANE_ID",
    "TAVOLA_PLATFORM_LANE_INDEX",
    "TAVOLA_PLATFORM_LANE_COUNT",
    "TAVOLA_PLATFORM_LANE_STEPS",
    "TAVOLA_PLATFORM_LANE_CREDENTIALS_JSON",
    "TAVOLA_PLATFORM_WORK_DIR",
    "TAVOLA_PLATFORM_EVIDENCE_DIR",
    "TAVOLA_PLATFORM_PORT_MIN",
    "TAVOLA_PLATFORM_PORT_MAX",
    "TAVOLA_PLATFORM_NO_PARALLEL",
  ]) {
    delete baseEnv[key];
  }
  const laneChildren = activeLanes.map((lane) => {
    const laneId = `lane-${lane.laneIndex}`;
    const credentials = {
      username: randomCredential(6, "tavola-"),
      password: randomCredential(24),
      scriptedApiKey: randomCredential(12, "tavola-scripted-key-"),
    };
    allSecrets.push(
      { label: `${laneId}_basic_auth_username`, value: credentials.username },
      { label: `${laneId}_basic_auth_password`, value: credentials.password },
      { label: `${laneId}_scripted_provider_api_key`, value: credentials.scriptedApiKey },
    );
    const env = buildLaneChildEnv({
      laneId,
      laneIndex: lane.laneIndex,
      laneCount: activeLanes.length,
      stepIds: lane.stepIds,
      parentWorkDir: workDir,
      parentEvidenceDir: evidenceDir,
      credentials,
      baseEnv: {
        ...baseEnv,
        TAVOLA_ENGINE_DIR: engineDir,
        TAVOLA_PLATFORM_TIER: "full",
      },
    });
    return { laneId, laneIndex: lane.laneIndex, stepIds: lane.stepIds, env, credentials };
  });

  // Spawn all lane children concurrently. Each child's stdout/stderr is
  // prefixed with its lane id. No global lock serializes Engine startup; the
  // disjoint port sub-ranges make concurrent binds safe.
  const scriptPath = fileURLToPath(import.meta.url);
  const childResults = await Promise.all(
    laneChildren.map((child) => {
      return new Promise((resolve) => {
        const childStarted = Date.now();
        const proc = spawn(process.execPath, [scriptPath, "--tier", "full"], {
          cwd: ROOT,
          env: child.env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        const prefix = `[${child.laneId}] `;
        proc.stdout.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split(/\r?\n/u)) {
            if (line) console.log(prefix + line);
          }
        });
        proc.stderr.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split(/\r?\n/u)) {
            if (line) console.error(prefix + line);
          }
        });
        proc.once("close", (code) => {
          resolve({
            laneId: child.laneId,
            laneIndex: child.laneIndex,
            exitCode: code ?? -1,
            durationMs: Date.now() - childStarted,
            stepIds: child.stepIds,
          });
        });
        proc.once("error", (error) => {
          resolve({
            laneId: child.laneId,
            laneIndex: child.laneIndex,
            exitCode: -1,
            durationMs: Date.now() - childStarted,
            stepIds: child.stepIds,
            spawnError: error.message,
          });
        });
      });
    }),
  );

  const wallMs = Date.now() - wallStarted;

  // Read each lane's results file and merge.
  const laneResultsList = [];
  for (const child of childResults) {
    const laneEvidenceDir = path.join(evidenceDir, child.laneId);
    const laneResultsPath = path.join(laneEvidenceDir, "platform-results.json");
    let laneResults = null;
    try {
      laneResults = JSON.parse(await readFile(laneResultsPath, "utf8"));
    } catch (error) {
      laneResultsList.push({
        laneId: child.laneId,
        durationMs: child.durationMs,
        exitCode: child.exitCode,
        results: null,
        readError: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    laneResultsList.push({
      laneId: child.laneId,
      durationMs: child.durationMs,
      exitCode: child.exitCode,
      results: laneResults,
    });
  }

  // Catalog and install run in every lane (each lane has its own Engine). The
  // merge deduplicates them. Per-lane secrets_scan records are excluded from
  // the merged steps and collected under lane details; the parent adds one
  // canonical secrets_scan over the merged evidence below.
  const merge = mergeLaneResults(laneResultsList, stepIds, {
    deduplicateIds: ["catalog", "install"],
    excludeStepIds: ["secrets_scan"],
  });

  // Every lane child must exit cleanly. The merge already fails on any
  // nonzero/null child exit code (it receives every child's exitCode above),
  // and this guard makes the parent status unable to disagree with
  // allLanesCompleted even if the merge inputs ever change shape.
  const allLanesCompleted = childResults.every((child) => child.exitCode === 0);

  // Build the parent results document. Per-lane secrets_scan records are
  // attached to their lane entries under `excludedSteps` rather than merged
  // as duplicate flow steps.
  const lanesWithExcluded = merge.lanes.map((lane) => ({
    ...lane,
    ...(merge.excludedSteps[lane.laneId]?.length > 0
      ? { excludedSteps: merge.excludedSteps[lane.laneId] }
      : {}),
  }));
  const parentResults = {
    schemaVersion: 1,
    generatedAt: startedAt,
    status: merge.ok ? "passed" : "failed",
    runState: merge.ok ? "completed" : "failed",
    tier,
    mode: "parallel-lanes",
    laneCount: activeLanes.length,
    wallDurationMs: wallMs,
    engine: { commit: null, version: null, capabilityApi: null },
    lanes: lanesWithExcluded,
    mergeErrors: merge.errors,
    steps: merge.steps,
    outputIsolation: {
      workingTreeDistBeforeSha256: workingTreeDistBefore,
    },
    cleanup: {},
    evidenceFiles: [],
    secretsScan: { status: "pending" },
  };

  // Copy engine/tavola metadata from the first lane that has it.
  for (const laneResult of laneResultsList) {
    if (laneResult.results?.engine?.commit && !parentResults.engine.commit) {
      parentResults.engine = laneResult.results.engine;
    }
    if (laneResult.results?.tavola?.version && !parentResults.tavola) {
      parentResults.tavola = laneResult.results.tavola;
    }
  }
  if (!parentResults.tavola) {
    parentResults.tavola = { id: PACKAGE_ID, version: null };
  }

  // Verify the Engine checkout is unchanged after all lanes finish.
  let engineStatusAfter = "";
  let statusReadError = null;
  if (existsSync(engineDir)) {
    try {
      engineStatusAfter = readGitStatus(engineDir);
    } catch (error) {
      statusReadError = error instanceof Error ? error.message : String(error);
    }
  }
  parentResults.cleanup = {
    engineStatusClean: engineStatusAfter === "" && !statusReadError,
    engineStatusUnchanged: engineStatusAfter === engineStatusBefore,
    allLanesCompleted,
    laneExitCodes: Object.fromEntries(childResults.map((child) => [child.laneId, child.exitCode])),
  };
  if (!allLanesCompleted) {
    parentResults.status = "failed";
    parentResults.runState = "failed";
  }
  if (!parentResults.cleanup.engineStatusClean || !parentResults.cleanup.engineStatusUnchanged) {
    parentResults.status = "failed";
    parentResults.runState = "failed";
  }

  const workingTreeDistAfterRun = await directorySha256(workingTreeDistPath);
  parentResults.outputIsolation = {
    ...parentResults.outputIsolation,
    workingTreeDistAfterRunSha256: workingTreeDistAfterRun,
    workingTreeDistUnchangedByRun: workingTreeDistAfterRun === workingTreeDistBefore,
  };
  if (parentResults.status === "passed" && !parentResults.outputIsolation.workingTreeDistUnchangedByRun) {
    parentResults.status = "failed";
    parentResults.runState = "failed";
  }

  // Secrets scan over the merged evidence and the repo, checking every lane's
  // credentials plus the parent's own replacements.
  const resultsPath = path.join(evidenceDir, "platform-results.json");
  const summaryPath = path.join(evidenceDir, "platform-summary.md");
  const scanRoots = [
    { label: "evidence", dir: evidenceDir, skipNames: new Set() },
    { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
  ];

  await writeJsonAtomic(resultsPath, parentResults);
  await writeFile(summaryPath, summaryMarkdown(parentResults), "utf8");
  const discovered = await discoverEvidenceFiles(evidenceDir).catch(() => []);
  const evidenceFiles = new Set(["platform-results.json", "platform-summary.md"]);
  for (const entry of discovered) {
    if (entry.kind === "file") evidenceFiles.add(entry.path);
  }
  parentResults.evidenceFiles = [...evidenceFiles].sort();
  await writeJsonAtomic(resultsPath, parentResults);
  await writeFile(summaryPath, summaryMarkdown(parentResults), "utf8");

  const scanStarted = Date.now();
  const scan = await scanForSecrets({ roots: scanRoots, secrets: allSecrets });
  parentResults.steps.push({
    id: "secrets_scan",
    title: "Secret scan of platform evidence and repository files",
    status: scan.passed ? "passed" : "failed",
    durationMs: Date.now() - scanStarted,
    details: {
      passed: scan.passed,
      scope: "platform evidence directory and repository files",
      scannedFiles: scan.scannedFiles,
      failures: scan.failures,
      secretsChecked: allSecrets.map((entry) => entry.label),
      method: scan.method,
    },
  });
  parentResults.secretsScan = {
    passed: scan.passed,
    scope: "platform evidence directory and repository files",
    scannedFiles: scan.scannedFiles,
    failures: scan.failures,
    secretsChecked: allSecrets.map((entry) => entry.label),
    method: scan.method,
  };
  if (!scan.passed) {
    parentResults.status = "failed";
    parentResults.runState = "failed";
  }
  await writeJsonAtomic(resultsPath, parentResults);
  await writeFile(summaryPath, summaryMarkdown(parentResults), "utf8");

  // Atomic artifact manifest over the merged evidence.
  try {
    const artifactManifest = await buildArtifactManifest(evidenceDir, {
      generatedAt: new Date().toISOString(),
      status: parentResults.status,
      tier: parentResults.tier,
    });
    await writeArtifactManifest(evidenceDir, artifactManifest);
  } catch (error) {
    parentResults.status = "failed";
    parentResults.runState = "failed";
    parentResults.artifactManifestError = error instanceof Error ? error.message : String(error);
    await writeJsonAtomic(resultsPath, parentResults).catch(() => undefined);
    await writeFile(summaryPath, summaryMarkdown(parentResults), "utf8").catch(() => undefined);
  }

  if (parentResults.status !== "passed") process.exitCode = 1;
  const passedCount = parentResults.steps.filter((step) => step.status === "passed").length;
  console.log(
    `Platform proof (full tier, ${activeLanes.length} lanes) ${parentResults.status}. ` +
      `Steps passed: ${passedCount}/${parentResults.steps.length}. Wall: ${Math.round(wallMs / 1000)}s. ` +
      `Evidence: ${path.relative(process.cwd(), evidenceDir) || "."}`,
  );
  for (const lane of merge.lanes) {
    console.log(
      `  ${lane.laneId}: ${lane.status} (${Math.round((lane.durationMs ?? 0) / 1000)}s, steps: ${lane.stepIds.join(", ")})`,
    );
  }
}

// Entry point: decide between parent orchestrator and single-process modes.
// Parent mode requires: full tier, no TAVOLA_PLATFORM_STEPS selection, and no
// TAVOLA_PLATFORM_LANE_ID (which marks a lane child). Everything else runs the
// serial single-process path unchanged.
async function main() {
  const laneId = process.env.TAVOLA_PLATFORM_LANE_ID;
  const tier = resolveTier();
  const requested = parseRequestedStepIds(process.env.TAVOLA_PLATFORM_STEPS);
  const laneSteps = process.env.TAVOLA_PLATFORM_LANE_STEPS;
  const isParentMode =
    !laneId &&
    !laneSteps &&
    tier === "full" &&
    requested.length === 0 &&
    process.env.TAVOLA_PLATFORM_NO_PARALLEL !== "1";
  if (isParentMode) {
    return runParentOrchestrator();
  }
  return runSingleProcess();
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
