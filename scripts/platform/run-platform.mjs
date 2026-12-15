import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as browserProof from "./browser-proof.mjs";
import { scanForSecrets } from "./secrets-scan.mjs";
import { DEFAULT_RELEASE_BRANCH, DEFAULT_RELEASE_OWNER, DEFAULT_RELEASE_REPO } from "../lib/release.mjs";
import {
  apiFetch,
  auditTlsVerificationEnv,
  buildEngineEnv,
  buildNoProxy,
  CATALOG_BASE_PATH,
  CATALOG_BASE_URL,
  CATALOG_URL,
  createEngineProcess,
  delay,
  findFreePort,
  findLanIPv4,
  generateCertificates,
  jsonPretty,
  modelHostFromUrl,
  OFFICIAL_CATALOG_URL,
  OFFICIAL_HISTORY_CATALOG_URL,
  PACKAGE_ID,
  PINNED_ENGINE_COMMIT,
  platformBuildDir,
  randomCredential,
  readGitCommit,
  readGitStatus,
  RELEASE_HOSTNAMES,
  restartEngine,
  runCommand,
  sha256Hex,
  startCatalogServer,
  stopEngine,
  waitForHealth,
} from "./support.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const PROOF_STEPS = [
  { id: "catalog", title: "Catalog lists Tavola and unchanged mirrored entries" },
  { id: "install", title: "Install Tavola through the Engine API, restart, and confirm activation" },
  { id: "home_ui", title: "Real browser: Home tab, create two campaigns, edit and save" },
  { id: "revision_conflict", title: "Stale UI save shows a conflict and keeps newer data" },
  { id: "reload_persistence", title: "Reload and Engine restart keep campaigns and revisions" },
  {
    id: "unauthorized_remote",
    title:
      "Same-host non-loopback access check (browser context and unsigned request from this machine's LAN address)",
  },
  {
    id: "mirrored_official_package",
    title:
      "Install an older mirrored official package, detect and apply its update, and check downgrade protection",
  },
  {
    id: "uninstall_reinstall",
    title: "Uninstall removes routes but keeps campaign documents; reinstall restores access",
  },
  { id: "model_probe", title: "Optional saved Connection picker and one model probe through the UI" },
  {
    id: "github_release_urls",
    title: "GitHub Release URL acceptance for catalog, artifact, and derived URLs",
  },
  {
    id: "release_asset_interception",
    title: "Release-prepared catalog and ZIP served at exact planned GitHub URLs through proxy interception",
  },
  { id: "secrets_scan", title: "Secret scan of platform evidence and repository files" },
];

function abortedStepNumber(results) {
  const failed = results.steps.find((step) => step.status === "failed");
  if (!failed) return null;
  const index = PROOF_STEPS.findIndex((entry) => entry.id === failed.id);
  return index >= 0 ? index + 1 : null;
}

function stepNotRunText(results) {
  return `not run (harness aborted at step ${abortedStepNumber(results) ?? "unknown"})`;
}

function pushSectionStatus(lines, heading, step, results) {
  lines.push(heading, "");
  if (!step) {
    lines.push(`${stepNotRunText(results)}.`, "");
    return false;
  }
  if (step.status === "failed") {
    const detail = step.details?.summary ?? step.details?.error ?? "";
    lines.push(`Status: failed.${detail ? ` ${detail}` : ""}`, "");
    return false;
  }
  if (step.status === "not_run") {
    lines.push(`Status: not_run. ${step.details?.reason ?? ""}`.trim(), "");
    return false;
  }
  return true;
}

function summaryMarkdown(results) {
  const lines = [];
  lines.push("# Tavola Milestone 1: stock-Engine platform proof", "");
  lines.push(`Date: ${results.generatedAt.slice(0, 10)}`, "");
  lines.push(`Status: ${results.status}`, "");
  lines.push(
    `Run start time: ${results.localConcurrency?.runStartTime ?? results.generatedAt}. No concurrent local Tavola harness, evaluation, or Engine processes were active at run start: ${results.localConcurrency?.noConcurrentLocalTavolaModelRunsActive === true}.`,
    "",
  );
  const engine = results.engine ?? {};
  const tavola = results.tavola ?? {};
  lines.push(
    `Engine: ${engine.version ?? "unknown"}, commit \`${engine.commit ?? "unknown"}\`, Capability API ${engine.capabilityApi ? `${engine.capabilityApi.major}.${engine.capabilityApi.minor}` : "unknown"}`,
    "",
  );
  lines.push(
    `Tavola: ${tavola.version ?? "unknown"}, archive sha256 \`${tavola.artifactSha256 ?? "unknown"}\`, ${tavola.artifactBytes ?? "unknown"} bytes`,
    "",
  );
  lines.push("## Mechanism", "");
  lines.push(
    "- Built `catalog.json` and the Tavola ZIP in fresh platform build directories under the work directory with `--base-url https://example.com/tavola-catalog` and `--mirror` of the official catalog that the pinned Engine derives.",
    `- Platform-built ZIP sha256 \`${results.tavola?.platformBuiltZipSha256 ?? "unknown"}\`. The working tree \`dist\` directory hash is unchanged by the platform run: ${results.outputIsolation?.workingTreeDistUnchangedByRun === true}.`,
    `- Served the catalog and ZIP from a local Node HTTPS server using a per-run test CA. The Engine trusted only that CA through \`NODE_EXTRA_CA_CERTS\`. TLS verification stayed enabled: ${results.preparation?.tlsVerificationAudit?.ok === true}.`,
    "- Ran a local CONNECT proxy for Engine outbound HTTPS with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`. The proxy sends `example.com:443` to the local HTTPS server and tunnels all other hosts to the internet, so mirrored official artifacts come from their real upstream URLs.",
    "- `example.com` resolves to public addresses because the Engine refuses a hostname that resolves to no address before its environment proxy can handle it.",
    "- Ran the isolated stock Engine checkout at the pinned commit with a fresh `DATA_DIR`, bound to `0.0.0.0` on a free port.",
    "",
  );
  const stepsById = new Map(results.steps.map((step) => [step.id, step]));
  lines.push("## Proof steps", "");
  for (const planned of PROOF_STEPS) {
    const step = stepsById.get(planned.id);
    if (!step) {
      lines.push(`### ${planned.id}. ${planned.title}`, "");
      lines.push(`Status: not_run. ${stepNotRunText(results)}.`, "");
      continue;
    }
    lines.push(`### ${step.id}. ${step.title}`, "");
    lines.push(`Status: ${step.status}. Time: ${step.durationMs} ms.`, "");
    if (step.details && typeof step.details.summary === "string") lines.push(step.details.summary, "");
    if (step.status === "failed" && step.details?.error) lines.push(`Error: ${step.details.error}`, "");
  }
  for (const step of results.steps) {
    if (PROOF_STEPS.some((planned) => planned.id === step.id)) continue;
    lines.push(`### ${step.id}. ${step.title}`, "");
    lines.push(`Status: ${step.status}. Time: ${step.durationMs} ms.`, "");
    if (step.details && typeof step.details.summary === "string") lines.push(step.details.summary, "");
  }
  const remoteStep = stepsById.get("unauthorized_remote");
  if (pushSectionStatus(lines, "## Same-host non-loopback access check (step 6)", remoteStep, results)) {
    const unsignedStatus = results.remoteAccess?.unsignedRemote?.status ?? "unknown";
    const loopbackStatus = results.remoteAccess?.loopbackStatus ?? "unknown";
    const signedStatus = results.remoteAccess?.signedInRemote?.status ?? "unknown";
    const signedCount = results.remoteAccess?.signedInRemote?.campaignCount ?? "unknown";
    lines.push(
      "- The isolated Engine listened on `0.0.0.0` and used Basic Auth with random per-run credentials held only in memory. The credentials are not written to this directory or to the Engine log.",
      "- This check uses this machine's LAN address on the same host. It does not use a remote device.",
      `- An unsigned request to \`/api/tavola/campaigns\` from this machine's LAN address returned HTTP ${unsignedStatus} and no campaign data (loopback returned HTTP ${loopbackStatus}).`,
      `- A browser signed in through the real \`/login\` form from this machine's LAN address received HTTP ${signedStatus} and ${signedCount} campaigns from \`/api/tavola/campaigns\`.`,
      "- No admin secret was configured. The package route gate accepts a signed-in browser session, so the signed-in same-host non-loopback read works without a secret.",
      `- Real physical-device model probe through the owner's remote path: ${results.realDeviceRemoteModelProbe?.status ?? "pending"} (not run by this harness).`,
      "",
    );
  }
  const mirrorStep = stepsById.get("mirrored_official_package");
  if (pushSectionStatus(lines, "## Mirrored official package (step 7)", mirrorStep, results)) {
    lines.push(
      "- The mirror kept every official catalog entry equal to the source entry, including artifact URL, sha256, and bytes.",
      "- The official package install used its original upstream URL and hash while the custom catalog was active.",
    );
    const updatePath = results.officialMirror?.updatePath;
    if (updatePath?.exercised) {
      lines.push(
        `- Update path exercised for ${updatePath.id}: installed ${updatePath.installedVersion} from the historical official catalog, switched the served catalog to the current mirror with the same catalog URL, saw the update in updates/pending, and updated to ${updatePath.version}.`,
        `- Historical catalog URL: ${updatePath.historicalCatalogUrl}. Historical entry stayed byte-equal to the source entry. Old artifact: ${updatePath.oldArtifactUrl} sha256 \`${updatePath.oldArtifactSha256}\`. New artifact: ${updatePath.newArtifactUrl} sha256 \`${updatePath.newArtifactSha256}\`.`,
      );
    } else {
      lines.push(
        "- Update path: not exercised. The dispatch allows an install-only check only when no older official version is available.",
      );
    }
    lines.push(
      "- Engine downgrade behavior: a catalog version equal to or older than the installed version is not offered in updates/pending (package-manager.service.ts:784) and install refuses a downgrade (package-manager.service.ts:367-375, 1122).",
      "",
    );
  }
  const releaseStep = stepsById.get("release_asset_interception");
  if (
    pushSectionStatus(lines, "## Release asset interception proof", releaseStep, results) &&
    releaseStep?.status === "passed"
  ) {
    lines.push(
      "- The release-prepared catalog and ZIP were served through local proxy interception at the exact planned GitHub URLs, including a 302 to a local release-assets host path with application/octet-stream.",
      "",
    );
    lines.push(
      "- This is an interception proof only. The post-publication check against the real GitHub URLs remains pending.",
      "",
    );
  }
  const githubStep = stepsById.get("github_release_urls");
  if (
    pushSectionStatus(lines, "## GitHub Release URL acceptance (step 10)", githubStep, results) &&
    results.githubRelease
  ) {
    lines.push(
      "- A GitHub Release asset URL for `catalog.json` is refused: GitHub serves release assets as `application/octet-stream` after a 302 to `release-assets.githubusercontent.com`, and the catalog reader allows only `application/json`, `text/plain`, or a missing Content-Type.",
      "- A GitHub Release asset URL for the package ZIP is accepted: the artifact download follows HTTPS redirects within the limit, has no Content-Type allowlist, and enforces the response size cap.",
      "- Derived URLs for a catalog URL ending in `/catalog.json`: `notes.json` and `store.json` sidecar URLs on the same base (optional; 404 is ignored), no preview overlay URL when an override is set, `docs.json` for documentation (redirect refused with `maxRedirects: 0`), and no rewriting of artifact, icon, or documentation URLs because the host is not the official raw host.",
      `- The harness computes \`documentationSidecarUrl\` and \`isOfficialCatalogUrl\` locally. Note: ${results.githubRelease.localDerivation?.note ?? "computed by the harness from Engine source rules, not returned by the Engine"}.`,
      "- Smallest workaround: publish `catalog.json` through `raw.githubusercontent.com` on a branch, tag, or commit (serves `text/plain`, no redirect), and keep the ZIP as a GitHub Release asset.",
      "",
    );
    const citations = results.githubRelease.citations ?? [];
    if (citations.length > 0) {
      lines.push("| File | Line | Rule |", "| --- | --- | --- |");
      for (const citation of citations)
        lines.push(`| \`${citation.file}\` | ${citation.line} | ${citation.rule} |`);
      lines.push("");
    }
  }
  const modelStep = stepsById.get("model_probe");
  if (pushSectionStatus(lines, "## Model probe (step 9)", modelStep, results)) {
    lines.push(`Status: ${modelStep.status}.`);
    if (modelStep.details?.modelId) {
      lines.push(
        `Model: \`${modelStep.details.modelId}\`; Connection display name: ${modelStep.details.connectionDisplayName}.`,
      );
      lines.push(`Outcome: ${modelStep.details.outcome ?? "not run"}.`);
      if (modelStep.details.metrics)
        lines.push("", "```json", JSON.stringify(modelStep.details.metrics, null, 2), "```");
    }
    lines.push("");
  }
  lines.push("## Secrets and cleanup", "");
  const scan = results.secretsScan;
  lines.push(
    `- Secret scan of platform evidence and repository files: ${scan?.passed ? "passed" : "failed"} over ${scan?.scannedFiles ?? 0} files.`,
    `- Engine checkout status is clean: ${results.cleanup?.engineStatusClean === true}.`,
    `- Engine process stopped and health unreachable: ${results.cleanup?.engineStopped === true && results.cleanup?.healthUnreachable === true}.`,
    `- Local HTTPS server and proxy closed: ${results.cleanup?.serversClosed === true}.`,
    "",
  );
  const screenshots = results.evidenceFiles ?? [];
  lines.push("## Evidence files", "");
  for (const file of screenshots) lines.push(`- \`${file}\``);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

async function waitForTavolaView(page, detailTitle) {
  const element = page.locator("marinara-capability-tavola").first();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const state = await element.evaluate((node, title) => {
      const root = node.shadowRoot;
      if (!root) return { loading: true, detail: false, list: false };
      const text = root.textContent ?? "";
      const headings = [...root.querySelectorAll("h2")].map((entry) => entry.textContent ?? "");
      return {
        loading: text.includes("Loading campaigns.") || text.includes("Loading campaign."),
        detail: headings.includes(title),
        list: headings.includes("Campaigns"),
      };
    }, detailTitle);
    if (!state.loading && (state.detail || state.list)) return state;
    await delay(250);
  }
  throw new Error("Tavola view did not finish loading.");
}

async function ensureDetailOpen(page, title) {
  const action = await waitForTavolaView(page, title);
  if (action.detail) return "detail";
  await browserProof.openCampaignViaUi(page, title);
  return "list-then-open";
}

function extractErrorField(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.error === "string" ? parsed.error : null;
  } catch {
    return null;
  }
}

function classifyTavolaProcessRole(commandLine) {
  const roles = [];
  if (/run-platform\.mjs/iu.test(commandLine)) roles.push("platform-proof");
  if (/eval-engine\.mjs|evaluate-model\.mjs|evaluate-rescore\.mjs/iu.test(commandLine))
    roles.push("evaluation");
  if (/packages[\\/]server[\\/]dist[\\/]index\.js|scripts[\\/]run-server\.mjs/iu.test(commandLine)) {
    roles.push("engine");
  }
  return roles;
}

async function auditLocalTavolaProcesses() {
  let entries = [];
  if (process.platform === "win32") {
    const result = await runCommand(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
      { cwd: ROOT, timeoutMs: 30_000 },
    );
    if (result.code !== 0) return { checked: false, count: 0, roles: [] };
    const text = result.stdout.trim();
    if (text) {
      const parsed = JSON.parse(text);
      entries = Array.isArray(parsed) ? parsed : [parsed];
    }
  } else {
    const result = await runCommand("ps", ["-eo", "pid=,args="], { cwd: ROOT, timeoutMs: 30_000 });
    if (result.code !== 0) return { checked: false, count: 0, roles: [] };
    entries = result.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim().match(/^(\d+)\s+(.*)$/u))
      .filter(Boolean)
      .map((match) => ({ ProcessId: Number(match[1]), CommandLine: match[2] }));
  }
  const roles = new Set();
  let count = 0;
  for (const entry of entries) {
    if (Number(entry?.ProcessId) === process.pid) continue;
    const commandLine = typeof entry?.CommandLine === "string" ? entry.CommandLine : "";
    const matched = classifyTavolaProcessRole(commandLine);
    if (matched.length === 0) continue;
    count += 1;
    for (const role of matched) roles.add(role);
  }
  return { checked: true, count, roles: [...roles].sort() };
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

async function main() {
  const startedAt = new Date().toISOString();
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  const stamp = Date.now();
  const workDir = path.resolve(
    process.env.TAVOLA_PLATFORM_WORK_DIR || path.join(os.tmpdir(), `tavola-platform-${stamp}`),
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
  const modelBaseUrl = process.env.TAVOLA_PLATFORM_MODEL_BASE_URL?.trim() || "";
  const modelApiKey = process.env.TAVOLA_PLATFORM_MODEL_API_KEY || "";
  const modelNameEnv = process.env.TAVOLA_PLATFORM_MODEL_NAME?.trim() || "";
  const modelHost = modelHostFromUrl(modelBaseUrl);
  const redactionSecrets = [credentials.username, credentials.password, modelApiKey].filter(Boolean);

  const results = {
    schemaVersion: 1,
    generatedAt: startedAt,
    status: "failed",
    engine: {
      commit: null,
      version: null,
      capabilityApi: null,
    },
    tavola: {
      id: PACKAGE_ID,
      version: null,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: null,
      artifactSha256: null,
      artifactBytes: null,
    },
    officialMirror: {
      catalogUrl: OFFICIAL_CATALOG_URL,
      packageCount: null,
      entriesUnchanged: false,
      installed: null,
      updatePathExercised: false,
    },
    remoteAccess: {
      scope:
        "Same-host non-loopback access check from this machine's LAN address. Not a separate remote device.",
      configuration:
        "Basic Auth with random per-run credentials not recorded; Engine bound to 0.0.0.0; no admin secret",
    },
    realDeviceRemoteModelProbe: {
      status: "pending",
      summary: "Real physical-device model probe through the owner's remote path is not run by this harness.",
    },
    localConcurrency: {
      runStartTime: startedAt,
      checked: false,
      noConcurrentLocalTavolaModelRunsActive: null,
    },
    outputIsolation: {},
    steps: [],
    secretsScan: { status: "pending" },
    cleanup: {},
    evidenceFiles: [],
    preparation: {},
  };
  const workingTreeDistPath = path.join(ROOT, "dist");
  const workingTreeDistBefore = await directorySha256(workingTreeDistPath);
  results.outputIsolation = {
    workingTreeDistBeforeSha256: workingTreeDistBefore,
  };

  const browserState = { browser: null, context: null, page: null, label: null, version: null };
  let catalogServer = null;
  let engineProcess = null;
  let engineBase = null;
  let engineInfo = null;
  let officialDocument = null;
  let officialCatalogPath = null;
  let historicalDocument = null;
  let historicalCatalogUrl = null;
  let historicalCatalogPath = null;
  let builtHistoryCatalogPath = null;
  let currentCatalogPath = null;
  let historicalEntry = null;
  let currentOfficialEntry = null;
  let builtCatalog = null;
  let tavolaEntry = null;
  let manifest = null;
  const officialPackageId = process.env.TAVOLA_PLATFORM_OFFICIAL_PACKAGE?.trim() || "3d-avatars";
  let lanIp = null;
  let serversClosedFlag = false;
  let engineStatusBefore = "";
  let currentStep = null;
  let campaignA = null;
  let campaignB = null;
  let githubProbe = null;
  const startedModel = Boolean(modelBaseUrl && modelApiKey);

  async function runStep(id, title, fn) {
    const started = Date.now();
    currentStep = { id, title, status: "failed", durationMs: 0, details: {} };
    results.steps.push(currentStep);
    try {
      const details = (await fn()) ?? {};
      const notRun = details.notRun === true;
      const { notRun: _notRun, ...cleanDetails } = details;
      currentStep.status = notRun ? "not_run" : "passed";
      currentStep.details = cleanDetails;
      currentStep.durationMs = Date.now() - started;
      return details;
    } catch (error) {
      currentStep.status = "failed";
      const extraDetails =
        error && typeof error === "object" && error.details && typeof error.details === "object"
          ? error.details
          : {};
      currentStep.details = {
        ...extraDetails,
        error: error instanceof Error ? error.message : String(error),
      };
      currentStep.durationMs = Date.now() - started;
      throw error;
    }
  }

  async function requireHealthy() {
    return waitForHealth(engineBase, 90_000);
  }

  async function engineSourceLine(relativePath, pattern) {
    if (!engineDir) return null;
    const source = await readFile(path.join(engineDir, relativePath), "utf8");
    const index = source.split(/\r?\n/u).findIndex((line) => pattern.test(line));
    return index >= 0 ? index + 1 : null;
  }

  try {
    const concurrencyAudit = await auditLocalTavolaProcesses();
    results.localConcurrency = {
      runStartTime: startedAt,
      checkedAt: new Date().toISOString(),
      auditMethod: "node process command line check before the run",
      checked: concurrencyAudit.checked,
      activeTavolaProcessCount: concurrencyAudit.count,
      activeRoles: concurrencyAudit.roles,
      noConcurrentLocalTavolaModelRunsActive: concurrencyAudit.checked ? concurrencyAudit.count === 0 : null,
    };
    if (concurrencyAudit.count > 0) {
      throw new Error(
        `Another local Tavola harness, evaluation, or Engine process was active at run start (${concurrencyAudit.count}). Stop it before the platform proof starts.`,
      );
    }
    if (!engineDir) {
      throw new Error(
        "Set TAVOLA_ENGINE_DIR to a built Engine checkout at commit c5a55b0e430a8a80b68fce284edc54a90cfdc7ac.",
      );
    }
    const prepStarted = Date.now();
    if (!existsSync(engineDir)) throw new Error("TAVOLA_ENGINE_DIR does not exist.");
    const serverEntry = path.join(engineDir, "packages", "server", "dist", "index.js");
    const clientEntry = path.join(engineDir, "packages", "client", "dist", "index.html");
    if (!existsSync(serverEntry) || !existsSync(clientEntry)) {
      throw new Error(
        "The Engine checkout is not built. In the Engine directory run: corepack pnpm install --frozen-lockfile; corepack pnpm build",
      );
    }
    const engineCommit = readGitCommit(engineDir);
    if (engineCommit !== PINNED_ENGINE_COMMIT) {
      throw new Error(
        `Engine HEAD is ${engineCommit}; expected pinned commit ${PINNED_ENGINE_COMMIT}. Check out the pinned commit before running test:platform.`,
      );
    }
    engineStatusBefore = readGitStatus(engineDir);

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
    if (metaResult.code !== 0)
      throw new Error("Could not read Engine version and Capability API from its built shared package.");
    const engineMeta = JSON.parse(metaResult.stdout.trim().split(/\r?\n/u).pop());
    engineInfo = { version: engineMeta.version, capabilityApi: engineMeta.capabilityApi };
    results.engine = {
      commit: engineCommit,
      version: engineInfo.version,
      capabilityApi: engineInfo.capabilityApi,
      cleanBefore: engineStatusBefore === "",
    };

    const officialResponse = await fetch(OFFICIAL_CATALOG_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!officialResponse.ok) {
      throw new Error(`Official catalog request failed with HTTP ${officialResponse.status}.`);
    }
    const officialText = await officialResponse.text();
    officialDocument = JSON.parse(officialText);
    if (officialDocument.schemaVersion !== 1 || !Array.isArray(officialDocument.packages)) {
      throw new Error("The official catalog does not have the expected shape.");
    }
    officialCatalogPath = path.join(workDir, "official-catalog.json");
    await writeFile(officialCatalogPath, officialText, "utf8");

    historicalCatalogUrl =
      process.env.TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL?.trim() || OFFICIAL_HISTORY_CATALOG_URL;
    if (!/^https:\/\//u.test(historicalCatalogUrl)) {
      throw new Error("TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL must use https://.");
    }
    const historicalResponse = await fetch(historicalCatalogUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!historicalResponse.ok) {
      throw new Error(`Historical official catalog request failed with HTTP ${historicalResponse.status}.`);
    }
    const historicalText = await historicalResponse.text();
    historicalDocument = JSON.parse(historicalText);
    if (historicalDocument.schemaVersion !== 1 || !Array.isArray(historicalDocument.packages)) {
      throw new Error("The historical official catalog does not have the expected shape.");
    }
    historicalCatalogPath = path.join(workDir, "official-history-catalog.json");
    await writeFile(historicalCatalogPath, historicalText, "utf8");
    historicalEntry = historicalDocument.packages.find((entry) => entry?.manifest?.id === officialPackageId);
    currentOfficialEntry = officialDocument.packages.find(
      (entry) => entry?.manifest?.id === officialPackageId,
    );
    if (!historicalEntry || !currentOfficialEntry) {
      throw new Error(
        `Official package ${officialPackageId} is missing from the current or historical catalog.`,
      );
    }
    assert.notEqual(
      historicalEntry.manifest.version,
      currentOfficialEntry.manifest.version,
      "historical catalog entry version differs from current version",
    );
    const oldArtifactResponse = await fetch(historicalEntry.artifact.url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!oldArtifactResponse.ok) {
      throw new Error(`Historical official artifact request failed with HTTP ${oldArtifactResponse.status}.`);
    }
    const oldArtifactBytes = Buffer.from(await oldArtifactResponse.arrayBuffer());
    const oldArtifactSha = sha256Hex(oldArtifactBytes);
    assert.equal(oldArtifactBytes.length, historicalEntry.artifact.bytes, "historical artifact bytes");
    assert.equal(oldArtifactSha, historicalEntry.artifact.sha256, "historical artifact sha256");

    const historyDistDir = platformBuildDir(workDir, "history");
    const historyBuild = await runCommand(
      process.execPath,
      [
        "scripts/build.mjs",
        "--base-url",
        CATALOG_BASE_URL,
        "--mirror",
        historicalCatalogPath,
        "--out",
        historyDistDir,
      ],
      { cwd: ROOT, timeoutMs: 120_000 },
    );
    if (historyBuild.code !== 0) {
      throw new Error(`Historical mirror build failed: ${historyBuild.stderr.trim().slice(0, 400)}`);
    }
    const historicalCatalogBytes = await readFile(path.join(historyDistDir, "catalog.json"));
    const historicalCatalogBuilt = JSON.parse(historicalCatalogBytes.toString("utf8"));
    builtHistoryCatalogPath = path.join(workDir, "catalog-history.json");
    await writeFile(builtHistoryCatalogPath, historicalCatalogBytes);
    const historicalMirrorEntries = historicalCatalogBuilt.packages.filter(
      (entry) => entry?.manifest?.id !== PACKAGE_ID,
    );
    assert.equal(
      historicalMirrorEntries.length,
      historicalDocument.packages.length,
      "historical mirror entry count",
    );
    for (let index = 0; index < historicalDocument.packages.length; index += 1) {
      assert.deepStrictEqual(
        historicalMirrorEntries[index],
        historicalDocument.packages[index],
        `historical mirror entry ${index}`,
      );
      assert.equal(
        JSON.stringify(historicalMirrorEntries[index]),
        JSON.stringify(historicalDocument.packages[index]),
        `historical mirror entry ${index} JSON bytes`,
      );
    }
    const historicalBuiltEntry = historicalMirrorEntries.find(
      (entry) => entry?.manifest?.id === officialPackageId,
    );
    assert.equal(
      JSON.stringify(historicalBuiltEntry),
      JSON.stringify(historicalEntry),
      "historical package entry byte-equal in built catalog",
    );

    const currentDistDir = platformBuildDir(workDir, "current");
    const buildResult = await runCommand(
      process.execPath,
      [
        "scripts/build.mjs",
        "--base-url",
        CATALOG_BASE_URL,
        "--mirror",
        officialCatalogPath,
        "--out",
        currentDistDir,
      ],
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
    const currentCatalogBytes = await readFile(path.join(currentDistDir, "catalog.json"));
    builtCatalog = JSON.parse(currentCatalogBytes.toString("utf8"));
    currentCatalogPath = path.join(workDir, "catalog-current.json");
    await writeFile(currentCatalogPath, currentCatalogBytes);
    manifest = JSON.parse(await readFile(path.join(currentDistDir, "package", "manifest.json"), "utf8"));
    tavolaEntry = builtCatalog.packages.find((entry) => entry?.manifest?.id === PACKAGE_ID);
    if (!tavolaEntry) throw new Error("The built catalog has no tavola entry.");
    const artifactName = `${manifest.id}-${manifest.version}.zip`;
    const artifactBytes = await readFile(path.join(currentDistDir, artifactName));
    const artifactSha = sha256Hex(artifactBytes);
    assert.equal(tavolaEntry.artifact.url, `${CATALOG_BASE_URL}/${artifactName}`, "catalog artifact URL");
    assert.equal(tavolaEntry.artifact.sha256, artifactSha, "catalog artifact sha256");
    assert.equal(tavolaEntry.artifact.bytes, artifactBytes.length, "catalog artifact byte length");
    results.tavola = {
      id: manifest.id,
      version: manifest.version,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: tavolaEntry.artifact.url,
      artifactSha256: artifactSha,
      artifactBytes: artifactBytes.length,
      platformBuiltZipSha256: artifactSha,
      manifestCapabilityApi: manifest.capabilityApi,
    };
    results.officialMirror.packageCount = officialDocument.packages.length;
    results.officialMirror.historicalCatalogUrl = historicalCatalogUrl;
    results.officialMirror.historicalCatalogSha256 = sha256Hex(Buffer.from(historicalText, "utf8"));

    const mirrorSourceEntries = officialDocument.packages;
    const builtMirrorEntries = builtCatalog.packages.filter((entry) => entry?.manifest?.id !== PACKAGE_ID);
    assert.equal(builtMirrorEntries.length, mirrorSourceEntries.length, "mirror entry count");
    for (let index = 0; index < mirrorSourceEntries.length; index += 1) {
      assert.deepStrictEqual(builtMirrorEntries[index], mirrorSourceEntries[index], `mirror entry ${index}`);
      assert.equal(
        JSON.stringify(builtMirrorEntries[index]),
        JSON.stringify(mirrorSourceEntries[index]),
        `mirror entry ${index} JSON bytes`,
      );
    }
    results.officialMirror.entriesUnchanged = true;

    const certs = await generateCertificates(path.join(workDir, "certs"));
    catalogServer = await startCatalogServer({ distDir: currentDistDir, certs, artifactName });
    catalogServer.setCatalogFile(currentCatalogPath);
    lanIp = findLanIPv4();
    if (!lanIp) {
      throw new Error(
        "No private non-loopback IPv4 interface was found, so the same-host non-loopback access check cannot run.",
      );
    }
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
      providerLocalUrlsEnabled: startedModel,
    });
    const tlsAudit = auditTlsVerificationEnv(env, certs.caCert);
    if (!tlsAudit.ok) {
      throw new Error(`TLS verification environment audit failed: ${tlsAudit.problems.join("; ")}`);
    }
    await mkdir(path.join(workDir, "data"), { recursive: true });
    const engineStarted = Date.now();
    engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets: redactionSecrets,
    });
    await requireHealthy();
    results.preparation = {
      durationMs: Date.now() - prepStarted,
      engineStartupMs: Date.now() - engineStarted,
      officialCatalogPackages: officialDocument.packages.length,
      officialCatalogSha256: sha256Hex(Buffer.from(officialText, "utf8")),
      historicalCatalogUrl,
      historicalCatalogPackages: historicalDocument.packages.length,
      historicalCatalogSha256: sha256Hex(Buffer.from(historicalText, "utf8")),
      historicalPackage: {
        id: officialPackageId,
        version: historicalEntry.manifest.version,
        artifactUrl: historicalEntry.artifact.url,
        artifactSha256: historicalEntry.artifact.sha256,
        artifactBytes: historicalEntry.artifact.bytes,
        artifactVerified: true,
      },
      mirrorEntriesByteEqual: true,
      testHost: "example.com",
      noProxyEntries: buildNoProxy({ lanIp, modelHost }).split(",").length,
      tlsVerification: tlsAudit.ok ? "enabled; test CA trusted with NODE_EXTRA_CA_CERTS" : "failed",
      tlsVerificationAudit: tlsAudit,
      envProxy: "NODE_USE_ENV_PROXY=1 with HTTPS_PROXY to local CONNECT proxy",
    };

    await runStep("catalog", "Catalog lists Tavola and unchanged mirrored entries", async () => {
      const catalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog", {
        timeoutMs: 30_000,
      });
      assert.equal(catalogResponse.status, 200, `catalog HTTP status: ${catalogResponse.status}`);
      const catalog = catalogResponse.json;
      assert.equal(catalog.provenance?.kind, "custom", "catalog provenance kind");
      assert.equal(catalog.provenance?.url, CATALOG_URL, "catalog provenance URL");
      assert.equal(catalog.packages.length, officialDocument.packages.length + 1, "catalog package count");
      const engineTavola = catalog.packages.find((entry) => entry?.manifest?.id === PACKAGE_ID);
      assert.ok(engineTavola, "tavola entry present in catalog");
      assert.equal(engineTavola.manifest.version, manifest.version, "tavola version");
      assert.equal(engineTavola.artifact.url, tavolaEntry.artifact.url, "tavola artifact URL");
      assert.equal(engineTavola.artifact.sha256, artifactSha, "tavola artifact sha256");
      assert.equal(engineTavola.artifact.bytes, artifactBytes.length, "tavola artifact bytes");
      assert.deepStrictEqual(engineTavola.manifest, manifest, "tavola manifest matches build");
      assert.equal(manifest.capabilityApi.major, 1, "manifest capability API major");
      assert.equal(manifest.capabilityApi.minor, 341, "manifest capability API minor");
      for (const officialEntry of officialDocument.packages) {
        const engineEntry = catalog.packages.find(
          (entry) => entry?.manifest?.id === officialEntry.manifest.id,
        );
        assert.ok(engineEntry, `mirrored entry ${officialEntry.manifest.id} present`);
        assert.deepStrictEqual(
          engineEntry,
          officialEntry,
          `mirrored entry ${officialEntry.manifest.id} unchanged through Engine catalog response`,
        );
      }
      const catalogHits = catalogServer.requestLog.filter(
        (entry) => entry.path === `${CATALOG_BASE_PATH}/catalog.json` && entry.status === 200,
      );
      assert.ok(catalogHits.length > 0, "Engine fetched catalog through the HTTPS server");
      const uniqueRequests = [
        ...new Set(catalogServer.requestLog.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)),
      ];
      return {
        summary: `Catalog returned ${catalog.packages.length} entries: Tavola plus ${officialDocument.packages.length} official mirror entries. Every non-Tavola entry equals the official catalog entry.`,
        catalogUrl: CATALOG_URL,
        provenanceKind: catalog.provenance.kind,
        packageCount: catalog.packages.length,
        officialPackageCount: officialDocument.packages.length,
        tavola: {
          manifestId: engineTavola.manifest.id,
          version: engineTavola.manifest.version,
          artifactUrl: engineTavola.artifact.url,
          artifactSha256: engineTavola.artifact.sha256,
          artifactBytes: engineTavola.artifact.bytes,
          capabilityApi: engineTavola.manifest.capabilityApi,
        },
        mirrorEntriesEqual: true,
        catalogRequestHits: catalogHits.length,
        httpsServerRequests: uniqueRequests,
      };
    });

    await runStep(
      "install",
      "Install Tavola through the Engine API, restart, and confirm activation",
      async () => {
        const install = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: { expectedVersion: manifest.version, expectedArtifactSha256: artifactSha, locale: "en" },
          timeoutMs: 60_000,
        });
        assert.equal(
          install.status,
          200,
          `install HTTP status: ${install.status} ${install.text.slice(0, 200)}`,
        );
        assert.equal(install.json?.id, PACKAGE_ID, "install response id");
        assert.equal(install.json?.version, manifest.version, "install response version");
        assert.equal(install.json?.status, "restart-required", "install status before restart");
        const artifactHits = catalogServer.requestLog.filter(
          (entry) => entry.path === `${CATALOG_BASE_PATH}/${artifactName}` && entry.status === 200,
        );
        assert.ok(artifactHits.length > 0, "Engine downloaded the ZIP from the HTTPS catalog server");

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine bootId changed after restart");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;

        const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
        assert.equal(installedResponse.status, 200, "installed list status");
        const installedTavola = installedResponse.json.find((entry) => entry.id === PACKAGE_ID);
        assert.ok(installedTavola, "tavola in installed list");
        assert.equal(installedTavola.status, "active", "installed status");
        assert.equal(installedTavola.readiness, "ready", "installed readiness");
        assert.equal(installedTavola.error, null, "installed error");
        assert.equal(installedTavola.version, manifest.version, "installed version");

        const health = await apiFetch(engineBase, "/api/health");
        assert.equal(health.status, 200, "health status");
        assert.equal(health.json?.capabilityPackages?.status, "ok", "health capability packages status");
        const diagnostic = health.json.capabilityPackages.packages.find((entry) => entry.id === PACKAGE_ID);
        assert.ok(diagnostic, "health diagnostic for tavola");
        assert.equal(diagnostic.status, "active", "health diagnostic status");
        assert.equal(diagnostic.readiness, "ready", "health diagnostic readiness");
        assert.equal(diagnostic.ready, true, "health diagnostic ready");
        assert.equal(diagnostic.hasServer, true, "health diagnostic has server");
        assert.equal(diagnostic.hasClient, true, "health diagnostic has client");

        const clientResponse = await fetch(`${engineBase}/api/capability-packages/${PACKAGE_ID}/client`, {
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
          "client bundle registers tag",
        );

        const assetPath = manifest.contributions.homeBrowserTab.iconPaths[0];
        const assetResponse = await fetch(
          `${engineBase}/api/capability-packages/${PACKAGE_ID}/assets/${assetPath}`,
          { signal: AbortSignal.timeout(15_000) },
        );
        assert.equal(assetResponse.status, 200, "icon asset status");
        assert.equal(assetResponse.headers.get("content-type"), "image/png", "icon asset content type");
        const assetBytes = Buffer.from(await assetResponse.arrayBuffer());
        const assetManifest = manifest.files.find((file) => file.path === assetPath);
        assert.equal(sha256Hex(assetBytes), assetManifest.sha256, "icon asset sha256");

        const routeResponse = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(
          routeResponse.status,
          200,
          `Tavola route status after activation: ${routeResponse.status}`,
        );
        assert.deepEqual(routeResponse.json, { campaigns: [] }, "Tavola campaign list initially empty");

        return {
          summary:
            "Install returned restart-required. After the Engine restart, Tavola was active and ready, its server routes answered 200, and the client bundle and icon were served with matching hashes.",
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
            tavola: diagnostic,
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
        };
      },
    );

    await runStep("home_ui", "Real browser: Home tab, create two campaigns, edit and save", async () => {
      const launched = await browserProof.launchBrowser(process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL);
      browserState.browser = launched.browser;
      browserState.label = launched.label;
      browserState.version = launched.version;
      browserState.context = await browserState.browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      browserState.page = await browserState.context.newPage();
      const page = browserState.page;
      const uiStarted = Date.now();
      const element = await browserProof.openHomeAndTavola(page, engineBase);
      const tabMounted = await element.evaluate((node) =>
        Boolean(node.shadowRoot && node.shadowRoot.querySelector(".tavola")),
      );
      assert.equal(tabMounted, true, "Tavola custom element mounted in Home");

      const fieldsA = {
        title: "The Flooded City",
        premise: "A river city wakes under rising water.",
        tone: "tense and hopeful",
        playerName: "Mara",
        playerDescription: "A ferry pilot with a borrowed lantern.",
      };
      const createdA = await browserProof.createCampaignViaUi(page, fieldsA);
      assert.equal(createdA.body.revision, 1, "campaign A revision after create");
      assert.match(createdA.body.campaign.id, /^tavola:campaign:/u);
      campaignA = {
        id: createdA.body.campaign.id,
        title: fieldsA.title,
        premise: fieldsA.premise,
        tone: fieldsA.tone,
        playerName: fieldsA.playerName,
        playerDescription: fieldsA.playerDescription,
        revision: createdA.body.revision,
      };
      await browserProof.backToCampaigns(page);

      const fieldsB = {
        title: "Salt Road",
        premise: "A caravan crosses a white desert with one sealed crate.",
        tone: "wry and dangerous",
        playerName: "Ivo",
        playerDescription: "A cartographer who distrusts maps.",
      };
      const createdB = await browserProof.createCampaignViaUi(page, fieldsB);
      assert.equal(createdB.body.revision, 1, "campaign B revision after create");
      campaignB = {
        id: createdB.body.campaign.id,
        title: fieldsB.title,
        premise: fieldsB.premise,
        tone: fieldsB.tone,
        playerName: fieldsB.playerName,
        playerDescription: fieldsB.playerDescription,
        revision: createdB.body.revision,
      };
      assert.notEqual(campaignA.id, campaignB.id, "campaign ids differ");
      await browserProof.backToCampaigns(page);
      const listTitles = await browserProof.listTitlesViaUi(page);
      assert.ok(listTitles.includes(campaignA.title), "campaign A listed");
      assert.ok(listTitles.includes(campaignB.title), "campaign B listed");

      const screenshotChecks = [];
      const listShot = "platform-tavola-list-wide.png";
      const listCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, listShot),
        ".tavola-list",
        { block: "center" },
      );
      screenshotChecks.push({ name: listShot, selector: ".tavola-list", ...listCheck });

      await browserProof.openCampaignViaUi(page, campaignA.title);
      const edited = await browserProof.editCampaignViaUi(page, {
        Premise: "A river city wakes under rising water and a broken lock.",
        Tone: "tense and urgent",
      });
      assert.equal(edited.status, 200, "UI save status");
      assert.equal(edited.body.revision, 2, "revision after UI edit");
      campaignA.premise = "A river city wakes under rising water and a broken lock.";
      campaignA.tone = "tense and urgent";
      campaignA.revision = edited.body.revision;
      const apiCheck = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
      );
      assert.equal(apiCheck.status, 200);
      assert.equal(apiCheck.json.revision, 2, "API revision after UI save");
      assert.equal(apiCheck.json.campaign.premise, campaignA.premise, "API premise after UI save");
      assert.equal(apiCheck.json.campaign.tone, campaignA.tone, "API tone after UI save");

      const detailShot = "platform-tavola-campaign-wide.png";
      const detailSelector = 'section[aria-labelledby="tavola-probe-heading"]';
      const detailCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, detailShot),
        detailSelector,
        {
          block: "center",
          mustBeVisible: ['section[aria-labelledby="tavola-detail-heading"] .tavola-form'],
        },
      );
      screenshotChecks.push({ name: detailShot, selector: detailSelector, ...detailCheck });
      await page.setViewportSize({ width: 390, height: 844 });
      await delay(400);
      await browserProof.closeMobileSidebar(page);
      const narrowShot = "platform-tavola-390.png";
      const narrowCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, narrowShot),
        detailSelector,
        {
          block: "center",
          mustBeVisible: [`${detailSelector} .tavola-form`],
        },
      );
      screenshotChecks.push({ name: narrowShot, selector: detailSelector, ...narrowCheck });
      await page.setViewportSize({ width: 1440, height: 900 });
      await delay(300);

      return {
        summary: `Home opened the Tavola tab, dismissed the first-run tutorial, the custom element mounted, two campaigns were created through the form, and an edit saved with revision ${edited.body.revision}. List, campaign detail, and 390px screenshots were captured with visibility assertions.`,
        browser: { label: launched.label, version: launched.version },
        uiOpenMs: Date.now() - uiStarted,
        tabMounted,
        campaigns: [
          { id: campaignA.id, title: campaignA.title, revision: 1 },
          { id: campaignB.id, title: campaignB.title, revision: 1 },
        ],
        listTitles,
        savedEdit: { status: edited.status, revision: edited.body.revision },
        screenshotChecks,
        screenshots: [listShot, detailShot, narrowShot],
      };
    });

    await runStep("revision_conflict", "Stale UI save shows a conflict and keeps newer data", async () => {
      const page = browserState.page;
      assert.ok(page, "browser page is open");
      const apiUpdate = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        {
          method: "PATCH",
          body: { expectedRevision: campaignA.revision, tone: "API newer tone" },
        },
      );
      assert.equal(apiUpdate.status, 200, `API update status: ${apiUpdate.status}`);
      assert.equal(apiUpdate.json.revision, campaignA.revision + 1, "API bumped revision");
      campaignA.tone = "API newer tone";
      campaignA.revision = apiUpdate.json.revision;
      const stale = await browserProof.saveStaleEditViaUi(page, { Title: "Stale edit from the UI" });
      assert.equal(stale.status, 409, "stale UI save returned 409");
      assert.equal(stale.body?.error, "conflict", "conflict error body");
      assert.equal(stale.body?.currentRevision, campaignA.revision, "conflict current revision");
      assert.equal(stale.saveDisabled, true, "save disabled while conflict is shown");
      const shot = "platform-tavola-conflict.png";
      const conflictCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, shot),
        ".tavola-conflict",
        { block: "center" },
      );
      const apiAfter = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
      );
      assert.equal(apiAfter.status, 200);
      assert.equal(apiAfter.json.revision, campaignA.revision, "revision unchanged by stale save");
      assert.equal(apiAfter.json.campaign.title, campaignA.title, "newer title intact");
      assert.equal(apiAfter.json.campaign.tone, "API newer tone", "newer tone intact");
      assert.equal(apiAfter.json.campaign.premise, campaignA.premise, "newer premise intact");
      return {
        summary: `A loopback API update bumped campaign A to revision ${apiUpdate.json.revision}. A stale UI save returned ${stale.status}, showed the conflict notice and current revision, disabled Save, and did not overwrite the newer data.`,
        apiUpdateBumpedTo: campaignA.revision,
        staleUiSaveStatus: stale.status,
        conflictBody: stale.body,
        conflictNoticeVisible: conflictCheck.ok,
        screenshotChecks: [{ name: shot, selector: ".tavola-conflict", ...conflictCheck }],
        saveDisabled: stale.saveDisabled,
        newerData: {
          revision: apiAfter.json.revision,
          title: apiAfter.json.campaign.title,
          tone: apiAfter.json.campaign.tone,
        },
        screenshots: [shot],
      };
    });

    await runStep(
      "reload_persistence",
      "Reload and Engine restart keep campaigns and revisions",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        await browserProof.reloadTavola(page);
        const viewAfterReload = await waitForTavolaView(page, campaignA.title);
        assert.equal(viewAfterReload.detail, true, "reload restores the campaign detail view");
        const reloadDetail = {
          title: await browserProof.readFieldValue(page, "Title"),
          tone: await browserProof.readFieldValue(page, "Tone"),
        };
        assert.equal(reloadDetail.title, campaignA.title, "reload title");
        assert.equal(reloadDetail.tone, "API newer tone", "reload tone");
        const reloadShot = "platform-tavola-reload-detail.png";
        const reloadCheck = await browserProof.captureTavolaScreenshot(
          page,
          path.join(evidenceDir, reloadShot),
          'section[aria-labelledby="tavola-detail-heading"]',
          { block: "center" },
        );
        await browserProof.backToCampaigns(page);
        const titlesAfterReload = await browserProof.listTitlesViaUi(page);
        assert.ok(titlesAfterReload.includes(campaignA.title), "campaign A after reload");
        assert.ok(titlesAfterReload.includes(campaignB.title), "campaign B after reload");
        const listAfterReload = await apiFetch(engineBase, "/api/tavola/campaigns");
        const byId = new Map((listAfterReload.json?.campaigns ?? []).map((entry) => [entry.id, entry]));
        assert.equal(
          byId.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision after reload",
        );
        assert.equal(
          byId.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision after reload",
        );

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine restart changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const listAfterRestart = await apiFetch(engineBase, "/api/tavola/campaigns");
        assert.equal(listAfterRestart.status, 200, "campaign list after Engine restart");
        const afterMap = new Map((listAfterRestart.json?.campaigns ?? []).map((entry) => [entry.id, entry]));
        assert.equal(afterMap.size, 2, "two campaigns after Engine restart");
        assert.equal(
          afterMap.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision after restart",
        );
        assert.equal(afterMap.get(campaignA.id)?.title, campaignA.title, "campaign A title after restart");
        assert.equal(
          afterMap.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision after restart",
        );
        assert.equal(afterMap.get(campaignB.id)?.title, campaignB.title, "campaign B title after restart");
        const detailAfterRestart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(detailAfterRestart.status, 200);
        assert.equal(detailAfterRestart.json.revision, campaignA.revision, "detail revision after restart");
        assert.equal(detailAfterRestart.json.campaign.tone, "API newer tone", "detail tone after restart");
        assert.equal(
          detailAfterRestart.json.campaign.premise,
          campaignA.premise,
          "detail premise after restart",
        );

        await browserProof.reloadTavola(page);
        const viewAfterRestart = await waitForTavolaView(page, campaignA.title);
        let uiTitleAfterRestart = null;
        let uiToneAfterRestart = null;
        if (viewAfterRestart.detail) {
          uiTitleAfterRestart = await browserProof.readFieldValue(page, "Title");
          uiToneAfterRestart = await browserProof.readFieldValue(page, "Tone");
        } else {
          await browserProof.openCampaignViaUi(page, campaignA.title);
          uiTitleAfterRestart = await browserProof.readFieldValue(page, "Title");
          uiToneAfterRestart = await browserProof.readFieldValue(page, "Tone");
        }
        assert.equal(uiTitleAfterRestart, campaignA.title, "UI title after restart");
        assert.equal(uiToneAfterRestart, "API newer tone", "UI tone after restart");
        const restartShot = "platform-tavola-restart.png";
        const restartCheck = await browserProof.captureTavolaScreenshot(
          page,
          path.join(evidenceDir, restartShot),
          'section[aria-labelledby="tavola-detail-heading"]',
          { block: "center" },
        );
        return {
          summary: `A full page reload and an Engine process restart (new bootId) kept both campaigns, their fields, and revisions ${campaignA.revision} and ${campaignB.revision} in the API and in the UI. The reload restored the detail view.`,
          pageReload: {
            detailShown: viewAfterReload.detail,
            detail: reloadDetail,
            listTitles: titlesAfterReload,
            apiRevisions: {
              [campaignA.id]: campaignA.revision,
              [campaignB.id]: campaignB.revision,
            },
          },
          screenshotChecks: [
            {
              name: reloadShot,
              selector: 'section[aria-labelledby="tavola-detail-heading"]',
              ...reloadCheck,
            },
            {
              name: restartShot,
              selector: 'section[aria-labelledby="tavola-detail-heading"]',
              ...restartCheck,
            },
          ],
          engineRestart: {
            bootIdChanged: restart.bootIdChanged,
            durationMs: restart.durationMs,
            apiCampaignCount: afterMap.size,
            campaignARevision: afterMap.get(campaignA.id)?.revision,
            campaignATitle: afterMap.get(campaignA.id)?.title,
            campaignBRevision: afterMap.get(campaignB.id)?.revision,
            campaignBTitle: afterMap.get(campaignB.id)?.title,
            detailTone: detailAfterRestart.json.campaign.tone,
            uiViewAfterReload: viewAfterRestart.detail ? "detail" : "list",
            uiTitleAfterRestart,
            uiToneAfterRestart,
          },
          screenshots: [
            ...(viewAfterReload.detail ? ["platform-tavola-reload-detail.png"] : []),
            restartShot,
          ],
        };
      },
    );

    await runStep(
      "unauthorized_remote",
      "Same-host non-loopback access check (browser context and unsigned request from this machine's LAN address)",
      async () => {
        assert.ok(lanIp, "non-loopback IPv4 interface available");
        const lanUrl = `http://${lanIp}:${new URL(engineBase).port}`;
        const unsigned = await fetch(`${lanUrl}/api/tavola/campaigns`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        const unsignedText = await unsigned.text();
        assert.ok(
          unsigned.status === 401 || unsigned.status === 403,
          `unsigned same-host non-loopback status was ${unsigned.status}`,
        );
        assert.equal(unsignedText.includes("tavola:campaign:"), false, "no campaign id in unsigned body");
        assert.equal(unsignedText.includes(campaignA.title), false, "no campaign title in unsigned body");
        assert.equal(unsignedText.includes(campaignB.title), false, "no campaign title in unsigned body");
        const loopback = await apiFetch(engineBase, "/api/tavola/campaigns");
        assert.equal(loopback.status, 200, "loopback access remains allowed");

        const signed = await browserProof.remoteSignInProof({
          browser: browserState.browser,
          lanUrl,
          username: credentials.username,
          password: credentials.password,
          campaignTitle: campaignA.title,
        });
        assert.equal(signed.status, 200, `signed-in same-host non-loopback status was ${signed.status}`);
        assert.equal(signed.campaignCount, 2, "signed-in same-host non-loopback sees both campaigns");
        assert.equal(signed.hasCampaign, true, "signed-in same-host non-loopback sees campaign A");
        results.remoteAccess = {
          scope:
            "Same-host non-loopback access check from this machine's LAN address. Not a separate remote device.",
          configuration:
            "Basic Auth with random per-run credentials held in memory only; Engine bound to 0.0.0.0; no admin secret; no IP allowlist",
          unsignedRemote: {
            status: unsigned.status,
            wwwAuthenticate: unsigned.headers.has("www-authenticate"),
            error: extractErrorField(unsignedText),
            containsCampaignData: false,
          },
          loopbackStatus: loopback.status,
          signedInRemote: {
            status: signed.status,
            campaignCount: signed.campaignCount,
            hasCampaign: signed.hasCampaign,
          },
          sameHostNonLoopback: true,
          remoteDevice: false,
        };
        return {
          summary: `An unsigned request from this machine's LAN address on the same host (not a separate remote device) returned ${unsigned.status} with no campaign data (loopback returned ${loopback.status}). Signing in through /login in a browser from the same LAN address returned ${signed.status} and both campaigns. Real physical-device model probe through the owner's remote path is pending and not run by this harness.`,
          ...results.remoteAccess,
          realDeviceRemoteModelProbe: results.realDeviceRemoteModelProbe,
        };
      },
    );

    await runStep(
      "mirrored_official_package",
      "Install an older mirrored official package, detect and apply its update, and check downgrade protection",
      async () => {
        assert.ok(historicalEntry && currentOfficialEntry);
        const oldVersion = historicalEntry.manifest.version;
        const newVersion = currentOfficialEntry.manifest.version;
        assert.equal(historicalEntry.manifest.id, officialPackageId);
        assert.equal(currentOfficialEntry.manifest.id, officialPackageId);

        catalogServer.setCatalogFile(builtHistoryCatalogPath);
        const phase1CatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(phase1CatalogResponse.status, 200, "historical catalog HTTP status");
        const historicalEngineEntry = phase1CatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.ok(historicalEngineEntry, "historical official package in engine catalog");
        assert.deepStrictEqual(
          historicalEngineEntry,
          historicalEntry,
          "historical entry unchanged through Engine catalog response",
        );
        assert.equal(historicalEngineEntry.manifest.version, oldVersion, "historical version served");
        assert.equal(
          historicalEngineEntry.artifact.url,
          historicalEntry.artifact.url,
          "historical artifact URL unchanged",
        );
        assert.equal(
          historicalEngineEntry.artifact.sha256,
          historicalEntry.artifact.sha256,
          "historical artifact hash unchanged",
        );
        const installOld = await apiFetch(
          engineBase,
          `/api/capability-packages/${encodeURIComponent(officialPackageId)}/install`,
          {
            method: "POST",
            body: {
              expectedVersion: oldVersion,
              expectedArtifactSha256: historicalEntry.artifact.sha256,
              locale: "en",
            },
            timeoutMs: 90_000,
          },
        );
        assert.equal(
          installOld.status,
          200,
          `old version install HTTP status: ${installOld.status} ${installOld.text.slice(0, 200)}`,
        );
        assert.equal(installOld.json?.id, officialPackageId, "installed old id");
        assert.equal(installOld.json?.version, oldVersion, "installed old version");
        let oldRestarted = false;
        let oldInstalled = installOld.json;
        if (oldInstalled?.status !== "active" || oldInstalled?.readiness !== "ready") {
          await restartEngine(engineBase, engineProcess);
          oldRestarted = true;
          const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
          oldInstalled = installedResponse.json?.find((entry) => entry.id === officialPackageId);
        }
        assert.equal(oldInstalled?.status, "active", "old version active");
        assert.equal(oldInstalled?.readiness, "ready", "old version ready");
        assert.equal(oldInstalled?.version, oldVersion, "old version in installed list");

        catalogServer.setCatalogFile(currentCatalogPath);
        const phase2CatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(phase2CatalogResponse.status, 200, "current catalog HTTP status");
        const currentEngineEntry = phase2CatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.ok(currentEngineEntry, "current official package in engine catalog");
        assert.deepStrictEqual(
          currentEngineEntry,
          currentOfficialEntry,
          "current official entry unchanged through Engine catalog response",
        );
        assert.equal(currentEngineEntry.manifest.version, newVersion, "current version served");

        const pendingResponse = await apiFetch(engineBase, "/api/capability-packages/updates/pending");
        assert.equal(pendingResponse.status, 200, "pending updates HTTP status");
        assert.ok(Array.isArray(pendingResponse.json), "pending updates is an array");
        const pendingUpdate = pendingResponse.json.find((entry) => entry.id === officialPackageId);
        assert.ok(pendingUpdate, "pending update reported for official package");
        assert.equal(pendingUpdate.installedVersion, oldVersion, "pending update installed version");
        assert.equal(pendingUpdate.version, newVersion, "pending update target version");
        assert.equal(
          pendingUpdate.artifactSha256,
          currentOfficialEntry.artifact.sha256,
          "pending update artifact sha256",
        );

        const updateInstall = await apiFetch(
          engineBase,
          `/api/capability-packages/${encodeURIComponent(officialPackageId)}/install`,
          {
            method: "POST",
            body: {
              expectedVersion: newVersion,
              expectedArtifactSha256: currentOfficialEntry.artifact.sha256,
              locale: "en",
            },
            timeoutMs: 90_000,
          },
        );
        assert.equal(
          updateInstall.status,
          200,
          `update install HTTP status: ${updateInstall.status} ${updateInstall.text.slice(0, 200)}`,
        );
        assert.equal(updateInstall.json?.id, officialPackageId, "updated official id");
        assert.equal(updateInstall.json?.version, newVersion, "updated official version");
        let updateRestarted = false;
        let updatedInstalled = updateInstall.json;
        if (updatedInstalled?.status !== "active" || updatedInstalled?.readiness !== "ready") {
          await restartEngine(engineBase, engineProcess);
          updateRestarted = true;
          const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
          updatedInstalled = installedResponse.json?.find((entry) => entry.id === officialPackageId);
        }
        assert.equal(updatedInstalled?.status, "active", "updated package active");
        assert.equal(updatedInstalled?.readiness, "ready", "updated package ready");
        assert.equal(updatedInstalled?.version, newVersion, "updated package version");
        const pendingAfterUpdate = await apiFetch(engineBase, "/api/capability-packages/updates/pending");
        assert.equal(pendingAfterUpdate.status, 200, "pending updates after update HTTP status");
        assert.equal(
          pendingAfterUpdate.json.some((entry) => entry.id === officialPackageId),
          false,
          "updated package no longer listed as pending",
        );

        catalogServer.setCatalogFile(builtHistoryCatalogPath);
        const downgradeCatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(downgradeCatalogResponse.status, 200);
        const downgradeEngineEntry = downgradeCatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.equal(
          downgradeEngineEntry?.manifest?.version,
          oldVersion,
          "older catalog entry is served for the downgrade check",
        );
        const pendingWithOlderCatalog = await apiFetch(
          engineBase,
          "/api/capability-packages/updates/pending",
        );
        assert.equal(pendingWithOlderCatalog.status, 200, "pending updates with older catalog HTTP status");
        const downgradeOffered = pendingWithOlderCatalog.json.some((entry) => entry.id === officialPackageId);
        assert.equal(downgradeOffered, false, "older catalog version is not offered as an update");
        catalogServer.setCatalogFile(currentCatalogPath);

        const packageManagerPath =
          "packages/server/src/services/capability-packages/package-manager.service.ts";
        const downgradeCitations = {
          pendingUpdateFilter: {
            file: packageManagerPath,
            line: await engineSourceLine(
              packageManagerPath,
              /if \(compareCapabilityPackageVersions\(entry\.manifest\.version, installed\.version\) <= 0\) return \[\];/u,
            ),
            rule: "A catalog entry equal to or older than the installed version is not offered as a pending update.",
          },
          downgradeRefusal: {
            file: packageManagerPath,
            line: await engineSourceLine(packageManagerPath, /function assertNotDowngrade\(/u),
            rule: "Install refuses a catalog version older than the installed version.",
          },
          installCall: {
            file: packageManagerPath,
            line: await engineSourceLine(
              packageManagerPath,
              /assertNotDowngrade\(initiallyInstalled, manifest\.version\);/u,
            ),
            rule: "The catalog install path calls the downgrade refusal before downloading an artifact.",
          },
        };
        assert.ok(
          Object.values(downgradeCitations).every((entry) => Number.isInteger(entry.line)),
          "downgrade source citations resolved",
        );

        results.officialMirror.installed = {
          id: officialPackageId,
          version: newVersion,
          previousVersion: oldVersion,
          mode: "install-update",
          sourceUrl: currentOfficialEntry.artifact.url,
          sha256: currentOfficialEntry.artifact.sha256,
        };
        results.officialMirror.updatePathExercised = true;
        results.officialMirror.updatePath = {
          exercised: true,
          id: officialPackageId,
          installedVersion: oldVersion,
          version: newVersion,
          historicalCatalogUrl,
          historicalCatalogSha256: results.preparation.historicalCatalogSha256,
          oldArtifactUrl: historicalEntry.artifact.url,
          oldArtifactSha256: historicalEntry.artifact.sha256,
          oldArtifactBytes: historicalEntry.artifact.bytes,
          newArtifactUrl: currentOfficialEntry.artifact.url,
          newArtifactSha256: currentOfficialEntry.artifact.sha256,
          newArtifactBytes: currentOfficialEntry.artifact.bytes,
          pendingUpdate,
          downgradeOfferedWhenOlderCatalogServed: downgradeOffered,
          downgradeCitations,
        };
        return {
          summary: `${officialPackageId} ${oldVersion} installed from the historical mirrored catalog (entry byte-equal to the source). The served catalog changed to the current mirror without changing MARINARA_AGENT_CATALOG_URL. updates/pending reported ${oldVersion} to ${newVersion}, the install API applied ${newVersion}, and an older catalog entry was not offered as a downgrade.`,
          id: officialPackageId,
          oldVersion,
          newVersion,
          historicalCatalogUrl,
          historicalCatalogEntryEqual: true,
          oldArtifact: {
            url: historicalEntry.artifact.url,
            sha256: historicalEntry.artifact.sha256,
            bytes: historicalEntry.artifact.bytes,
          },
          currentCatalogEntryEqual: true,
          newArtifact: {
            url: currentOfficialEntry.artifact.url,
            sha256: currentOfficialEntry.artifact.sha256,
            bytes: currentOfficialEntry.artifact.bytes,
          },
          installOld: {
            status: installOld.status,
            version: installOld.json.version,
            initialStatus: installOld.json.status,
            finalStatus: oldInstalled.status,
            finalReadiness: oldInstalled.readiness,
            restarted: oldRestarted,
          },
          pendingUpdate,
          updateInstall: {
            status: updateInstall.status,
            version: updateInstall.json.version,
            initialStatus: updateInstall.json.status,
            finalStatus: updatedInstalled.status,
            finalReadiness: updatedInstalled.readiness,
            restarted: updateRestarted,
          },
          pendingAfterUpdateOffersPackage: false,
          downgradeCheck: {
            olderCatalogEntryVersion: downgradeEngineEntry.manifest.version,
            pendingOffersPackage: downgradeOffered,
          },
          downgradeCitations,
        };
      },
    );

    await runStep(
      "uninstall_reinstall",
      "Uninstall removes routes but keeps campaign documents; reinstall restores access",
      async () => {
        const removed = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}`, {
          method: "DELETE",
        });
        assert.equal(
          removed.status,
          200,
          `uninstall HTTP status: ${removed.status} ${removed.text.slice(0, 200)}`,
        );
        assert.equal(removed.json?.restartRequired, true, "uninstall reports restartRequired");
        const immediateRoute = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(immediateRoute.status, 404, `route after uninstall was ${immediateRoute.status}`);

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "restart after uninstall changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const routeAfterRestart = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(routeAfterRestart.status, 404, "route absent after restart");
        const installedAfterRemove = await apiFetch(engineBase, "/api/capability-packages/installed");
        assert.equal(
          installedAfterRemove.json.some((entry) => entry.id === PACKAGE_ID),
          false,
          "tavola removed from installed list",
        );

        const storageRoot = path.join(workDir, "data", "storage");
        const documentsDir = path.join(storageRoot, "tables", "capability_documents");
        const shardFiles = (await readdir(documentsDir).catch(() => [])).filter((name) =>
          /^[^.].*\.json$/u.test(name),
        );
        assert.ok(shardFiles.length > 0, "capability_documents shard files exist on disk");
        const rows = [];
        for (const name of shardFiles) {
          const shard = JSON.parse(await readFile(path.join(documentsDir, name), "utf8"));
          assert.ok(Array.isArray(shard), `shard ${name} is an array`);
          rows.push(...shard);
        }
        const campaignRows = rows.filter((row) => row.packageId === PACKAGE_ID && row.kind === "campaign");
        assert.equal(campaignRows.length, 2, "two campaign document rows remain");
        const rowsById = new Map(campaignRows.map((row) => [row.id, row]));
        assert.equal(rowsById.get(campaignA.id)?.revision, campaignA.revision, "campaign A row revision");
        assert.equal(rowsById.get(campaignB.id)?.revision, campaignB.revision, "campaign B row revision");
        assert.equal(rowsById.get(campaignA.id)?.name, campaignA.title, "campaign A row name");
        assert.ok(
          rowsById.get(campaignA.id)?.data.includes(campaignA.premise),
          "campaign A document data remains on disk",
        );

        const reinstall = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: { expectedVersion: manifest.version, expectedArtifactSha256: artifactSha, locale: "en" },
          timeoutMs: 60_000,
        });
        assert.equal(reinstall.status, 200, `reinstall HTTP status: ${reinstall.status}`);
        assert.equal(reinstall.json?.status, "restart-required", "reinstall status before restart");
        const restartAgain = await restartEngine(engineBase, engineProcess);
        assert.equal(restartAgain.bootIdChanged, true, "restart after reinstall changed bootId");
        delete restartAgain.bootIdBefore;
        delete restartAgain.bootIdAfter;
        const installedAfterReinstall = await apiFetch(engineBase, "/api/capability-packages/installed");
        const reinstalled = installedAfterReinstall.json.find((entry) => entry.id === PACKAGE_ID);
        assert.equal(reinstalled?.status, "active", "reinstalled active");
        assert.equal(reinstalled?.readiness, "ready", "reinstalled ready");
        const campaignsAfter = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(campaignsAfter.status, 200, "campaign list after reinstall");
        assert.equal(campaignsAfter.json.campaigns.length, 2, "campaign count after reinstall");
        const restored = new Map(campaignsAfter.json.campaigns.map((entry) => [entry.id, entry]));
        assert.equal(
          restored.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision restored",
        );
        assert.equal(restored.get(campaignA.id)?.title, campaignA.title, "campaign A title restored");
        assert.equal(
          restored.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision restored",
        );
        assert.equal(restored.get(campaignB.id)?.title, campaignB.title, "campaign B title restored");
        const detailRestored = await apiFetch(
          engineBase,
          `/api/${PACKAGE_ID}/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(detailRestored.status, 200);
        assert.equal(detailRestored.json.revision, campaignA.revision, "campaign A detail revision restored");
        assert.equal(detailRestored.json.campaign.premise, campaignA.premise, "campaign A premise restored");

        await browserProof.reloadTavola(browserState.page);
        await ensureDetailOpen(browserState.page, campaignA.title);
        const uiTitle = await browserProof.readFieldValue(browserState.page, "Title");
        const uiPremise = await browserProof.readFieldValue(browserState.page, "Premise");
        assert.equal(uiTitle, campaignA.title, "UI title restored after reinstall");
        assert.equal(uiPremise, campaignA.premise, "UI premise restored after reinstall");
        const restoredShot = "platform-tavola-reinstalled.png";
        const restoredCheck = await browserProof.captureTavolaScreenshot(
          browserState.page,
          path.join(evidenceDir, restoredShot),
          'section[aria-labelledby="tavola-detail-heading"]',
          { block: "center" },
        );

        return {
          summary:
            "Uninstall returned restartRequired and the Tavola routes returned 404 immediately and after restart. The capability_documents table on disk still held both campaign rows with their revisions and data. Reinstall plus restart restored API and UI access to the same campaigns.",
          screenshotChecks: [
            {
              name: restoredShot,
              selector: 'section[aria-labelledby="tavola-detail-heading"]',
              ...restoredCheck,
            },
          ],
          uninstall: {
            status: removed.status,
            restartRequired: removed.json.restartRequired,
            immediateRouteStatus: immediateRoute.status,
            afterRestartRouteStatus: routeAfterRestart.status,
            removedFromInstalledList: true,
          },
          documentStore: {
            directory: "storage/tables/capability_documents",
            shardFiles: shardFiles.length,
            packageId: PACKAGE_ID,
            kind: "campaign",
            rowCount: campaignRows.length,
            revisions: campaignRows.map((row) => ({ id: row.id, revision: row.revision, name: row.name })),
            campaignDataPresent: true,
          },
          reinstall: {
            status: reinstall.status,
            restartRequired: reinstall.json.restartRequired,
            restarted: true,
            finalStatus: reinstalled.status,
            finalReadiness: reinstalled.readiness,
            apiCampaignCount: campaignsAfter.json.campaigns.length,
            campaignARevision: detailRestored.json.revision,
            campaignAPremise: detailRestored.json.campaign.premise,
            uiRestored: true,
          },
          screenshots: [restoredShot],
        };
      },
    );

    await runStep(
      "model_probe",
      "Optional saved Connection picker and one model probe through the UI",
      async () => {
        if (!startedModel) {
          return {
            notRun: true,
            reason:
              "TAVOLA_PLATFORM_MODEL_BASE_URL and TAVOLA_PLATFORM_MODEL_API_KEY are not set; optional model probe skipped.",
          };
        }
        let modelName = modelNameEnv;
        if (!modelName) {
          const modelsResponse = await fetch(`${modelBaseUrl.replace(/\/+$/u, "")}/models`, {
            headers: { Authorization: `Bearer ${modelApiKey}`, Accept: "application/json" },
            signal: AbortSignal.timeout(15_000),
          });
          if (!modelsResponse.ok) {
            throw new Error(`Model list request failed with HTTP ${modelsResponse.status}.`);
          }
          const listed = await modelsResponse.json();
          modelName = listed?.data?.[0]?.id;
          if (typeof modelName !== "string" || !modelName) {
            throw new Error("Could not discover a model ID from /v1/models.");
          }
        }
        const connectionDisplayName = "Tavola evaluation model";
        const connectionResponse = await apiFetch(engineBase, "/api/connections", {
          method: "POST",
          body: {
            name: connectionDisplayName,
            provider: "custom",
            baseUrl: modelBaseUrl,
            apiKey: modelApiKey,
            model: modelName,
            maxContext: 32768,
            treatAsLocalEndpoint: true,
          },
          timeoutMs: 30_000,
        });
        assert.ok(
          connectionResponse.status === 200 || connectionResponse.status === 201,
          `connection create HTTP status: ${connectionResponse.status}`,
        );
        const connectionId = connectionResponse.json?.id;
        assert.ok(typeof connectionId === "string" && connectionId.length > 0, "connection id returned");
        assert.equal(connectionResponse.json?.name, connectionDisplayName, "connection display name saved");

        await browserProof.reloadTavola(browserState.page);
        await ensureDetailOpen(browserState.page, campaignA.title);
        const picked = await browserProof.selectConnectionViaUi(browserState.page, connectionDisplayName);
        assert.equal(picked.status, 200, "connection save status");
        assert.equal(
          picked.body?.campaign?.narratorConnectionId,
          connectionId,
          "campaign stores connection id",
        );
        campaignA.revision = picked.body.revision;
        const campaignBefore = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(campaignBefore.status, 200, "campaign detail before model probe");

        const startedProbe = await browserProof.sendProbeViaUi(
          browserState.page,
          "I ask the ferryman how to cross the flooded river.",
        );
        assert.equal(startedProbe.status, 202, `probe start status: ${startedProbe.status}`);
        const jobId = startedProbe.body?.jobId;
        assert.ok(typeof jobId === "string" && jobId.length > 0, "probe job id");
        const timeoutEnv = process.env.TAVOLA_PLATFORM_MODEL_TIMEOUT_MS?.trim();
        const timeoutMs = timeoutEnv ? Number(timeoutEnv) : 600_000;
        assert.ok(
          Number.isFinite(timeoutMs) && timeoutMs > 0,
          `TAVOLA_PLATFORM_MODEL_TIMEOUT_MS must be a positive number; got ${timeoutEnv}`,
        );
        const waitStartedAt = Date.now();
        const deadline = waitStartedAt + timeoutMs;
        let view = null;
        let lastView = null;
        while (Date.now() < deadline) {
          const polled = await apiFetch(engineBase, `/api/tavola/probes/${encodeURIComponent(jobId)}`, {
            timeoutMs: 15_000,
          });
          if (polled.status === 200) {
            lastView = polled.json;
            if (["succeeded", "failed", "cancelled"].includes(polled.json?.status)) {
              view = polled.json;
              break;
            }
          }
          await delay(500);
        }
        if (!view) {
          const elapsedMs = Date.now() - waitStartedAt;
          let cancelStatus = null;
          let cancelView = null;
          let cancelTransportError = null;
          try {
            const cancel = await apiFetch(
              engineBase,
              `/api/tavola/probes/${encodeURIComponent(jobId)}/cancel`,
              { method: "POST", timeoutMs: 15_000 },
            );
            cancelStatus = cancel.status;
            cancelView = cancel.json;
          } catch (error) {
            cancelTransportError = (error instanceof Error ? error.message : String(error)).slice(0, 120);
          }
          const lastJob = {
            status: lastView?.status ?? null,
            metrics: lastView?.metrics ?? null,
            errorCode: lastView?.error?.code ?? null,
          };
          const cancel = {
            status: cancelStatus,
            jobStatus: cancelView?.status ?? null,
            errorCode: cancelView?.error?.code ?? null,
            ...(cancelTransportError ? { transportError: cancelTransportError } : {}),
          };
          const timeoutError = new Error("The probe job did not reach a terminal state before the timeout.");
          timeoutError.details = {
            summary: `Model probe timed out after ${elapsedMs} ms (timeout ${timeoutMs} ms). Last job status: ${lastJob.status ?? "unknown"}. Cancel route returned HTTP ${cancelStatus ?? "no response"} with job status ${cancel.jobStatus ?? "unknown"}.`,
            timeoutMs,
            elapsedMs,
            lastJob,
            cancel,
          };
          throw timeoutError;
        }
        assert.equal(
          view.status,
          "succeeded",
          `model probe must succeed; got ${view.status} ${view.error?.code ?? ""}`.trim(),
        );
        const beatsCount = Array.isArray(view.result?.beats) ? view.result.beats.length : 0;
        assert.ok(beatsCount >= 1, `model probe must return at least one validated beat; got ${beatsCount}`);
        const uiOutcome = await browserProof.waitForProbeUiOutcome(browserState.page, 60_000);
        assert.equal(uiOutcome.outcome, "validated_beats", "UI shows validated beats for a succeeded probe");
        const campaignAfter = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(campaignAfter.status, 200, "campaign detail after model probe");
        assert.equal(
          campaignAfter.json.revision,
          campaignBefore.json.revision,
          "model probe does not change the campaign revision",
        );
        assert.deepEqual(
          campaignAfter.json.campaign,
          campaignBefore.json.campaign,
          "model probe does not change campaign data",
        );
        const probeShot = "platform-tavola-model-probe.png";
        const probeCheck = await browserProof.captureTavolaScreenshot(
          browserState.page,
          path.join(evidenceDir, probeShot),
          ".tavola-result-stack",
          { block: "center", mustBeVisible: [".tavola-beats"] },
        );
        const metricKeys = [
          "latencyMs",
          "finishReason",
          "promptTokens",
          "outputTokens",
          "reasoningTokens",
          "reasoningTokenSource",
          "reasoningEffort",
          "mode",
          "contextLimit",
          "outputLimit",
          "modelName",
          "providerImplementation",
          "unknownContextLimit",
          "jsonParsedFirstPass",
          "schemaValidFirstPass",
          "strictCompliantFirstPass",
          "repairAttempted",
          "repairSucceeded",
          "finalUsable",
          "strictCompliantFinal",
          "semanticViolationCount",
          "rejectedItemCount",
          "rejectedItemCountByKind",
          "droppedFieldCount",
          "capacityFailure",
        ];
        const metrics = Object.fromEntries(
          metricKeys.map((key) => [key, view.metrics && key in view.metrics ? view.metrics[key] : null]),
        );
        const missingConnectionId = "tavola-missing-connection-check";
        const setMissingConnection = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
          {
            method: "PATCH",
            body: {
              expectedRevision: campaignAfter.json.revision,
              narratorConnectionId: missingConnectionId,
            },
          },
        );
        assert.equal(setMissingConnection.status, 200, "missing connection test setup status");
        const missingStart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}/probes`,
          { method: "POST", body: { action: { kind: "say", text: "Hello." } } },
        );
        assert.ok(
          missingStart.status === 409 || missingStart.status === 400,
          `missing connection probe status was ${missingStart.status}`,
        );
        assert.ok(
          ["connection_missing", "connection_unavailable"].includes(missingStart.json?.error),
          `missing connection error was ${missingStart.json?.error}`,
        );
        assert.ok(
          typeof missingStart.json?.message === "string" && missingStart.json.message.length <= 300,
          "missing connection error message is bounded",
        );
        const restoreConnection = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
          {
            method: "PATCH",
            body: {
              expectedRevision: setMissingConnection.json.revision,
              narratorConnectionId: connectionId,
            },
          },
        );
        assert.equal(restoreConnection.status, 200, "restore narrator connection status");
        campaignA.revision = restoreConnection.json.revision;

        return {
          summary: `Saved Connection selected through the host picker; the UI probe succeeded with ${beatsCount} validated beats for ${modelName} and no campaign change. A probe with a missing connection returned the bounded error ${missingStart.json.error}.`,
          ran: true,
          connectionDisplayName,
          modelId: modelName,
          provider: "custom",
          connectionMaxContext: 32768,
          connectionSave: { status: picked.status, revision: picked.body.revision },
          jobStatus: view.status,
          outcome: "validated_beats",
          beatsCount,
          choicesCount: view.result?.choices?.length ?? null,
          metrics,
          error: null,
          campaignUnchanged: {
            revisionBefore: campaignBefore.json.revision,
            revisionAfter: campaignAfter.json.revision,
            dataEqual: true,
          },
          missingConnectionCheck: {
            campaignId: campaignA.id,
            connectionId: missingConnectionId,
            status: missingStart.status,
            error: missingStart.json.error,
            messageBounded: true,
          },
          restoredConnectionId: connectionId,
          uiOutcome: uiOutcome.outcome,
          screenshotChecks: [{ name: probeShot, selector: ".tavola-result-stack", ...probeCheck }],
          screenshots: [probeShot],
        };
      },
    );

    await runStep(
      "github_release_urls",
      "GitHub Release URL acceptance for catalog, artifact, and derived URLs",
      async () => {
        const probeOutPath = path.join(workDir, "github-release-probe.json");
        const probeEnv = { ...process.env };
        for (const key of Object.keys(probeEnv)) {
          if (
            /^(?:https?_proxy|no_proxy|all_proxy|node_use_env_proxy)$/iu.test(key) ||
            key.startsWith("TAVOLA_") ||
            key === "NODE_EXTRA_CA_CERTS"
          ) {
            delete probeEnv[key];
          }
        }
        probeEnv.DATA_DIR = path.join(workDir, "probe-data");
        probeEnv.MARINARA_ENV_FILE = path.join(workDir, "probe-data", ".env");
        const probeResult = await runCommand(
          process.execPath,
          [
            path.join(ROOT, "scripts", "platform", "github-release-probe.mjs"),
            "--engine-dir",
            engineDir,
            "--out",
            probeOutPath,
          ],
          { cwd: ROOT, env: probeEnv, timeoutMs: 180_000 },
        );
        if (probeResult.code !== 0) {
          throw new Error(
            `GitHub Release probe failed: ${(probeResult.stderr || probeResult.stdout).trim().slice(0, 400)}`,
          );
        }
        githubProbe = JSON.parse(await readFile(probeOutPath, "utf8"));
        const findings = githubProbe.findings;
        assert.equal(
          findings.githubReleaseCatalogAccepted,
          false,
          "GitHub Release catalog URL must be refused",
        );
        assert.equal(
          findings.catalogRejectionReasonMatchesContentType,
          true,
          "catalog refusal is Content-Type",
        );
        assert.equal(findings.githubReleaseArtifactAccepted, true, "GitHub Release artifact URL is accepted");
        assert.equal(githubProbe.releaseAssetProbe.artifactAttempt.contentType, "application/octet-stream");
        assert.equal(
          githubProbe.releaseAssetProbe.artifactAttempt.finalUrlHost,
          "release-assets.githubusercontent.com",
        );
        assert.equal(findings.artifactSizeCapEnforced, true, "artifact size cap is enforced");
        assert.equal(
          findings.rawGitHubCatalogAccepted,
          true,
          "raw.githubusercontent.com catalog URL is accepted",
        );
        assert.equal(findings.docsSidecarRefusesRedirect, true, "docs sidecar reader refuses redirects");
        assert.equal(githubProbe.derivedUrls.previewOverlay, null, "preview overlay disabled with override");
        assert.match(githubProbe.derivedUrls.releaseNotesUrl, /\/notes\.json$/u);
        assert.match(githubProbe.derivedUrls.storeUrl, /\/store\.json$/u);
        assert.match(githubProbe.localDerivation.documentationSidecarUrl, /\/docs\.json$/u);
        assert.equal(githubProbe.localDerivation.isOfficialCatalogUrl, false);
        assert.equal(typeof githubProbe.localDerivation.note, "string");
        assert.equal(
          githubProbe.derivedUrls.artifactUrlAfterRewrite,
          "https://github.com/example-owner/tavola-package/releases/download/v0.1.0/tavola-0.1.0.zip",
        );
        assert.equal(githubProbe.derivedUrls.artifactSourceIssue, null);
        assert.ok(
          githubProbe.citations.length > 0 && githubProbe.citations.every((entry) => entry.line > 0),
          "every citation has a source line",
        );
        results.githubRelease = {
          releaseAssetProbe: githubProbe.releaseAssetProbe,
          rawGitHubWorkaroundProbe: githubProbe.rawGitHubWorkaroundProbe,
          docsSidecarProbe: githubProbe.docsSidecarProbe,
          derivedUrls: githubProbe.derivedUrls,
          localDerivation: githubProbe.localDerivation,
          findings,
          citations: githubProbe.citations,
        };
        return {
          summary:
            "GitHub Release catalog URL refused because release assets are application/octet-stream. Release ZIP asset accepted with HTTPS redirects and size cap. A raw.githubusercontent.com catalog URL is accepted; the ZIP can remain a release asset. The harness computes documentationSidecarUrl and isOfficialCatalogUrl locally from Engine source rules; the Engine does not return them.",
          findings,
          releaseAssetProbe: githubProbe.releaseAssetProbe,
          rawGitHubWorkaroundProbe: githubProbe.rawGitHubWorkaroundProbe,
          docsSidecarProbe: githubProbe.docsSidecarProbe,
          derivedUrls: githubProbe.derivedUrls,
          localDerivation: githubProbe.localDerivation,
          citations: githubProbe.citations,
        };
      },
    );

    await runStep(
      "release_asset_interception",
      "Release-prepared catalog and ZIP served at exact planned GitHub URLs through proxy interception",
      async () => {
        const releaseOwner = process.env.TAVOLA_RELEASE_OWNER?.trim() || DEFAULT_RELEASE_OWNER;
        const releaseRepo = process.env.TAVOLA_RELEASE_REPO?.trim() || DEFAULT_RELEASE_REPO;
        const releaseBranch = process.env.TAVOLA_RELEASE_BRANCH?.trim() || DEFAULT_RELEASE_BRANCH;
        const releasePrepareEnv = { ...process.env };
        for (const key of Object.keys(releasePrepareEnv)) {
          if (
            key === "TAVOLA_RELEASE_TAG" ||
            key === "TAVOLA_RELEASE_MIRROR" ||
            key === "TAVOLA_CATALOG_MIRROR" ||
            key === "TAVOLA_RELEASE_OUT" ||
            key === "TAVOLA_BUILD_OUT"
          ) {
            delete releasePrepareEnv[key];
          }
        }
        const releaseDir = path.join(workDir, "release-assets");
        const releasePrepare = await runCommand(
          process.execPath,
          [
            path.join(ROOT, "scripts", "release-prepare.mjs"),
            "--tag",
            `v${manifest.version}`,
            "--mirror",
            officialCatalogPath,
            "--out",
            releaseDir,
          ],
          { cwd: ROOT, env: releasePrepareEnv, timeoutMs: 180_000 },
        );
        if (releasePrepare.code !== 0) {
          throw new Error(
            `Release preparation failed: ${(releasePrepare.stderr || releasePrepare.stdout).trim().slice(0, 400)}`,
          );
        }
        const releaseArtifactName = `${manifest.id}-${manifest.version}.zip`;
        const releaseCatalogBytes = await readFile(path.join(releaseDir, "catalog.json"));
        const releaseCatalog = JSON.parse(releaseCatalogBytes.toString("utf8"));
        const releaseArtifactBytes = await readFile(path.join(releaseDir, releaseArtifactName));
        const releaseSumsBytes = await readFile(path.join(releaseDir, "SHA256SUMS"));
        const releaseSums = releaseSumsBytes.toString("utf8");
        const releaseZipSha = sha256Hex(releaseArtifactBytes);
        const releaseCatalogSha = sha256Hex(releaseCatalogBytes);
        const expectedCatalogUrl = `https://raw.githubusercontent.com/${releaseOwner}/${releaseRepo}/${releaseBranch}/catalog.json`;
        const expectedArtifactUrl = `https://github.com/${releaseOwner}/${releaseRepo}/releases/download/v${manifest.version}/${releaseArtifactName}`;
        assert.equal(releaseCatalog.provenance?.url, expectedCatalogUrl, "release catalog provenance URL");
        const releaseTavola = releaseCatalog.packages?.find((entry) => entry?.manifest?.id === PACKAGE_ID);
        assert.ok(releaseTavola, "release catalog has tavola entry");
        assert.equal(releaseTavola.artifact.url, expectedArtifactUrl, "release artifact URL");
        assert.equal(releaseTavola.artifact.sha256, releaseZipSha, "release artifact sha256");
        assert.equal(releaseTavola.artifact.bytes, releaseArtifactBytes.length, "release artifact bytes");
        const releaseMirrorEntries = releaseCatalog.packages.filter(
          (entry) => entry?.manifest?.id !== PACKAGE_ID,
        );
        assert.equal(
          releaseMirrorEntries.length,
          officialDocument.packages.length,
          "release mirror entry count",
        );
        for (let index = 0; index < officialDocument.packages.length; index += 1) {
          assert.deepStrictEqual(
            releaseMirrorEntries[index],
            officialDocument.packages[index],
            `release mirror entry ${index}`,
          );
          assert.equal(
            JSON.stringify(releaseMirrorEntries[index]),
            JSON.stringify(officialDocument.packages[index]),
            `release mirror entry ${index} JSON bytes`,
          );
        }
        assert.equal(
          releaseSums,
          `${releaseCatalogSha}  catalog.json\n${releaseZipSha}  ${releaseArtifactName}\n`,
          "SHA256SUMS matches release asset bytes",
        );

        const releaseCatalogPath = new URL(expectedCatalogUrl).pathname;
        const releaseArtifactPath = new URL(expectedArtifactUrl).pathname;
        const redirectPath = `/github-production-release-asset/tavola/${releaseArtifactName}`;
        const releaseAssetRedirectUrl = `https://release-assets.githubusercontent.com${redirectPath}?sp=r&sv=2018-11-09&sr=b`;
        catalogServer.addInterceptedHosts(RELEASE_HOSTNAMES);
        catalogServer.setRoute("raw.githubusercontent.com", releaseCatalogPath, {
          file: path.join(releaseDir, "catalog.json"),
          contentType: "text/plain; charset=utf-8",
        });
        catalogServer.setRoute("github.com", releaseArtifactPath, {
          status: 302,
          headers: { location: releaseAssetRedirectUrl, "content-type": "text/html; charset=utf-8" },
          body: "",
        });
        catalogServer.setRoute("release-assets.githubusercontent.com", redirectPath, {
          file: path.join(releaseDir, releaseArtifactName),
          contentType: "application/octet-stream",
        });

        const releaseDataDir = path.join(workDir, "release-data");
        await mkdir(releaseDataDir, { recursive: true });
        const releasePort = await findFreePort();
        const releaseBase = `http://127.0.0.1:${releasePort}`;
        const releaseCredentials = {
          username: randomCredential(6, "tavola-release-"),
          password: randomCredential(24),
        };
        const releaseEnv = buildEngineEnv({
          workDir,
          dataDir: releaseDataDir,
          port: releasePort,
          proxyPort: catalogServer.proxyPort,
          caCert: certs.caCert,
          catalogUrl: expectedCatalogUrl,
          lanIp,
          modelHost: null,
          credentials: releaseCredentials,
        });
        releaseEnv.HOST = "127.0.0.1";
        const releaseTlsAudit = auditTlsVerificationEnv(releaseEnv, certs.caCert);
        assert.equal(
          releaseTlsAudit.ok,
          true,
          `release Engine TLS audit failed: ${releaseTlsAudit.problems.join("; ")}`,
        );
        const logStart = catalogServer.requestLog.length;
        let releaseProcess = null;
        let releaseCleanup = { stopped: false, healthUnreachable: false };
        let releaseDetails = null;
        try {
          releaseProcess = await createEngineProcess({
            engineDir,
            workDir,
            env: releaseEnv,
            secrets: [releaseCredentials.username, releaseCredentials.password],
            logName: "release-engine.log",
          });
          await waitForHealth(releaseBase, 90_000);

          const releaseCatalogResponse = await apiFetch(releaseBase, "/api/capability-packages/catalog", {
            timeoutMs: 30_000,
          });
          assert.equal(
            releaseCatalogResponse.status,
            200,
            `release catalog HTTP status: ${releaseCatalogResponse.status}`,
          );
          const servedReleaseCatalog = releaseCatalogResponse.json;
          assert.equal(servedReleaseCatalog.provenance?.kind, "custom");
          assert.equal(servedReleaseCatalog.provenance?.url, expectedCatalogUrl);
          assert.equal(
            servedReleaseCatalog.packages.length,
            officialDocument.packages.length + 1,
            "release catalog package count",
          );
          const servedReleaseTavola = servedReleaseCatalog.packages.find(
            (entry) => entry?.manifest?.id === PACKAGE_ID,
          );
          assert.ok(servedReleaseTavola, "served release catalog has tavola");
          assert.equal(servedReleaseTavola.artifact.url, expectedArtifactUrl);
          assert.equal(servedReleaseTavola.artifact.sha256, releaseZipSha);
          assert.equal(servedReleaseTavola.artifact.bytes, releaseArtifactBytes.length);
          assert.deepStrictEqual(servedReleaseTavola.manifest, releaseTavola.manifest);
          for (const officialEntry of officialDocument.packages) {
            const servedMirror = servedReleaseCatalog.packages.find(
              (entry) => entry?.manifest?.id === officialEntry.manifest.id,
            );
            assert.deepStrictEqual(
              servedMirror,
              officialEntry,
              `release served mirror entry ${officialEntry.manifest.id}`,
            );
          }

          const releaseInstall = await apiFetch(
            releaseBase,
            `/api/capability-packages/${PACKAGE_ID}/install`,
            {
              method: "POST",
              body: {
                expectedVersion: manifest.version,
                expectedArtifactSha256: releaseZipSha,
                locale: "en",
              },
              timeoutMs: 60_000,
            },
          );
          assert.equal(
            releaseInstall.status,
            200,
            `release install HTTP status: ${releaseInstall.status} ${releaseInstall.text.slice(0, 200)}`,
          );
          assert.equal(releaseInstall.json?.id, PACKAGE_ID);
          assert.equal(releaseInstall.json?.version, manifest.version);
          assert.equal(releaseInstall.json?.status, "restart-required");
          const releaseRestart = await restartEngine(releaseBase, releaseProcess);
          assert.equal(releaseRestart.bootIdChanged, true, "release Engine restart changed bootId");
          const releaseInstalledResponse = await apiFetch(releaseBase, "/api/capability-packages/installed");
          const releaseInstalled = releaseInstalledResponse.json?.find((entry) => entry.id === PACKAGE_ID);
          assert.equal(releaseInstalled?.status, "active", "release installed active");
          assert.equal(releaseInstalled?.readiness, "ready", "release installed ready");
          assert.equal(releaseInstalled?.version, manifest.version, "release installed version");
          const releaseRouteCheck = await apiFetch(releaseBase, `/api/${PACKAGE_ID}/campaigns`);
          assert.equal(releaseRouteCheck.status, 200, "release installed route status");

          const releaseLogs = catalogServer.requestLog.slice(logStart);
          const catalogHits = releaseLogs.filter(
            (entry) =>
              entry.host === "raw.githubusercontent.com" &&
              entry.path === releaseCatalogPath &&
              entry.local === true &&
              entry.status === 200 &&
              String(entry.contentType ?? "").startsWith("text/plain"),
          );
          const redirectHits = releaseLogs.filter(
            (entry) =>
              entry.host === "github.com" &&
              entry.path === releaseArtifactPath &&
              entry.local === true &&
              entry.status === 302,
          );
          const assetHits = releaseLogs.filter(
            (entry) =>
              entry.host === "release-assets.githubusercontent.com" &&
              entry.path === redirectPath &&
              entry.local === true &&
              entry.status === 200 &&
              entry.contentType === "application/octet-stream" &&
              entry.bytes === releaseArtifactBytes.length,
          );
          assert.ok(catalogHits.length > 0, "Engine fetched exact raw catalog URL locally");
          assert.ok(redirectHits.length > 0, "Engine hit exact GitHub release download URL locally");
          assert.ok(assetHits.length > 0, "Engine followed redirect to local octet-stream asset");
          const localRequests = releaseLogs.filter((entry) => entry.local === true);
          const forwardedRequests = releaseLogs.filter((entry) => entry.forwarded === true);
          releaseDetails = {
            summary:
              "Interception proof only: served the release-prepared catalog at the exact raw.githubusercontent.com catalog URL (text/plain) and served the ZIP at the exact github.com release download URL with a 302 to a local release-assets host path (application/octet-stream). Tavola installed from that catalog and became active and ready. Other traffic on those intercepted hosts was forwarded to the real hosts. The post-publication check against real GitHub URLs is still pending.",
            interceptionProof: true,
            postPublicationCheck: {
              status: "pending",
              reason: "The GitHub release and catalog branch are not published.",
              script: "scripts/platform/post-publish-check.mjs",
            },
            releaseConfig: {
              owner: releaseOwner,
              repo: releaseRepo,
              branch: releaseBranch,
              tag: `v${manifest.version}`,
              forwardedFromEnvironment: {
                owner: Boolean(process.env.TAVOLA_RELEASE_OWNER?.trim()),
                repo: Boolean(process.env.TAVOLA_RELEASE_REPO?.trim()),
                branch: Boolean(process.env.TAVOLA_RELEASE_BRANCH?.trim()),
              },
            },
            artifacts: [
              {
                name: "catalog.json",
                sha256: releaseCatalogSha,
                bytes: releaseCatalogBytes.length,
              },
              {
                name: releaseArtifactName,
                sha256: releaseZipSha,
                bytes: releaseArtifactBytes.length,
              },
              {
                name: "SHA256SUMS",
                sha256: sha256Hex(releaseSumsBytes),
                bytes: releaseSumsBytes.length,
                content: releaseSums,
              },
            ],
            routes: {
              catalogUrl: expectedCatalogUrl,
              catalogContentType: "text/plain; charset=utf-8",
              artifactUrl: expectedArtifactUrl,
              redirectStatus: 302,
              redirectUrl: releaseAssetRedirectUrl,
              assetContentType: "application/octet-stream",
            },
            servedCatalog: {
              provenanceKind: servedReleaseCatalog.provenance.kind,
              provenanceUrl: servedReleaseCatalog.provenance.url,
              packageCount: servedReleaseCatalog.packages.length,
              tavolaArtifactUrl: servedReleaseTavola.artifact.url,
              tavolaArtifactSha256: servedReleaseTavola.artifact.sha256,
            },
            apiCalls: {
              catalogStatus: releaseCatalogResponse.status,
              installStatus: releaseInstall.status,
              restartBootIdChanged: releaseRestart.bootIdChanged,
              installedStatus: releaseInstalled.status,
              installedReadiness: releaseInstalled.readiness,
              routeStatus: releaseRouteCheck.status,
            },
            engineFetches: {
              catalogHits: catalogHits.length,
              redirectHits: redirectHits.length,
              assetHits: assetHits.length,
              localRequests: localRequests.map((entry) => ({
                host: entry.host,
                method: entry.method,
                path: entry.path,
                status: entry.status,
                contentType: entry.contentType,
                bytes: entry.bytes,
              })),
              forwardedRequestCount: forwardedRequests.length,
            },
          };
        } finally {
          const stopResult = await stopEngine(releaseProcess, releaseBase).catch(() => ({
            stopped: false,
            healthReachable: true,
          }));
          releaseCleanup = {
            stopped: stopResult.stopped === true,
            healthUnreachable: stopResult.healthReachable === false,
          };
        }
        assert.equal(releaseCleanup.stopped, true, "release Engine stopped");
        assert.equal(releaseCleanup.healthUnreachable, true, "release Engine health unreachable");
        releaseDetails.releaseEngineCleanup = releaseCleanup;
        results.releaseInterception = releaseDetails;
        return releaseDetails;
      },
    );

    currentStep = null;
    results.status = "passed";
  } catch (error) {
    results.status = "failed";
    results.error = error instanceof Error ? error.message : String(error);
    if (currentStep && currentStep.status !== "failed") currentStep.status = "failed";
  } finally {
    if (browserState.context) await browserState.context.close().catch(() => undefined);
    if (browserState.browser) await browserState.browser.close().catch(() => undefined);
    const stopResult = await stopEngine(engineProcess, engineBase).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    if (catalogServer) {
      try {
        serversClosedFlag = (await catalogServer.close()) === true;
      } catch {
        serversClosedFlag = false;
      }
    } else {
      serversClosedFlag = true;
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
      serversClosed: serversClosedFlag,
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
    results.evidenceFiles = [
      "platform-results.json",
      "platform-summary.md",
      ...[
        "platform-tavola-list-wide.png",
        "platform-tavola-campaign-wide.png",
        "platform-tavola-390.png",
      ].filter((name) => results.steps.some((step) => (step.details?.screenshots ?? []).includes(name))),
      ...results.steps
        .flatMap((step) => step.details?.screenshots ?? [])
        .filter(
          (name, index, list) =>
            ![
              "platform-tavola-list-wide.png",
              "platform-tavola-campaign-wide.png",
              "platform-tavola-390.png",
            ].includes(name) && list.indexOf(name) === index,
        ),
    ];
    const resultsPath = path.join(evidenceDir, "platform-results.json");
    const summaryPath = path.join(evidenceDir, "platform-summary.md");
    const secrets = [
      { label: "basic_auth_username", value: credentials.username },
      { label: "basic_auth_password", value: credentials.password },
      ...(modelApiKey ? [{ label: "model_api_key", value: modelApiKey }] : []),
    ];
    const scanRoots = [
      { label: "evidence", dir: evidenceDir, skipNames: new Set() },
      { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
    ];
    results.secretsScan = { status: "pending" };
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
    results.evidenceFiles = results.evidenceFiles.filter((file, index, list) => list.indexOf(file) === index);
    await writeFile(resultsPath, jsonPretty(results), "utf8");
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    const finalScan = await scanForSecrets({ roots: scanRoots, secrets });
    if (!finalScan.passed) {
      results.status = "failed";
      results.secretsScan = { ...results.secretsScan, passed: false, finalPassFailures: finalScan.failures };
      await writeFile(resultsPath, jsonPretty(results), "utf8");
      await writeFile(summaryPath, summaryMarkdown(results), "utf8");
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
