import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const engineDir = argValue("--engine-dir");
const outPath = argValue("--out");
if (!engineDir || !outPath) {
  console.error("Usage: github-release-probe.mjs --engine-dir <dir> --out <file>");
  process.exit(2);
}

const RELEASE_ASSET_URL = "https://github.com/cli/cli/releases/download/v2.62.0/gh_2.62.0_checksums.txt";
const GITHUB_CATALOG_URL =
  "https://github.com/example-owner/tavola-package/releases/download/v0.1.0/catalog.json";
const GITHUB_ARTIFACT_URL =
  "https://github.com/example-owner/tavola-package/releases/download/v0.1.0/tavola-0.1.0.zip";
const OFFICIAL_CATALOG_RAW_URL =
  "https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/catalog/v2/catalog.json";

const dist = path.join(engineDir, "packages", "server", "dist");
const { safeFetch } = await import(pathToFileURL(path.join(dist, "platform", "http-client.js")).href);
const packageManager = await import(
  pathToFileURL(path.join(dist, "services", "capability-packages", "package-manager.service.js")).href
);
const shared = await import(
  pathToFileURL(path.join(engineDir, "packages", "shared", "dist", "index.js")).href
);

const catalogOptions = {
  policy: { allowedProtocols: ["https:"] },
  maxResponseBytes: 2 * 1024 * 1024,
  allowedContentTypes: ["application/json", "text/plain"],
  allowMissingContentType: true,
  decodeCompressedResponse: true,
  headers: {
    Accept: "application/json, text/plain;q=0.9",
    "User-Agent": "MarinaraEngine/2.5.3",
  },
  signal: AbortSignal.timeout(15_000),
  agentOptions: { bodyTimeout: 15_000, headersTimeout: 15_000 },
};

const artifactOptions = {
  policy: { allowedProtocols: ["https:"] },
  maxResponseBytes: 10 * 1024 * 1024,
  signal: AbortSignal.timeout(120_000),
  agentOptions: { bodyTimeout: 120_000, headersTimeout: 30_000 },
};

const docsSidecarOptions = (url) => ({
  signal: AbortSignal.timeout(15_000),
  policy: { allowedProtocols: ["https:"], allowedOrigins: [new URL(url).origin], maxRedirects: 0 },
  maxResponseBytes: 2 * 1024 * 1024,
  allowedContentTypes: ["text/plain", "text/markdown", "application/json"],
  allowMissingContentType: true,
  decodeCompressedResponse: true,
});

async function attempt(fn) {
  try {
    return await fn();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const catalogAttempt = await attempt(async () => {
  const response = await safeFetch(RELEASE_ASSET_URL, catalogOptions);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: buffer.length,
  };
});

const artifactAttempt = await attempt(async () => {
  let finalUrl = null;
  const response = await safeFetch(RELEASE_ASSET_URL, {
    ...artifactOptions,
    onFinalUrl: (url) => {
      finalUrl = url;
    },
  });
  if (!response.ok) return { ok: false, status: response.status };
  const buffer = Buffer.from(await response.arrayBuffer());
  const final = new URL(finalUrl);
  const original = new URL(RELEASE_ASSET_URL);
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: buffer.length,
    finalUrlHost: final.hostname,
    finalUrlProtocol: final.protocol,
    redirectedCrossHost: final.hostname !== original.hostname,
  };
});

const oversizeAttempt = await attempt(async () => {
  const response = await safeFetch(RELEASE_ASSET_URL, {
    ...artifactOptions,
    maxResponseBytes: 100,
  });
  await response.arrayBuffer();
  return { ok: true };
});

const rawCatalogAttempt = await attempt(async () => {
  const response = await safeFetch(OFFICIAL_CATALOG_RAW_URL, catalogOptions);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    ok: response.ok,
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: buffer.length,
  };
});

const docsSidecarAttempt = await attempt(async () => {
  const response = await safeFetch(RELEASE_ASSET_URL, docsSidecarOptions(RELEASE_ASSET_URL));
  await response.arrayBuffer();
  return { ok: true, status: response.status };
});

const httpClientPath = "packages/server/src/platform/http-client.ts";
const packageManagerPath = "packages/server/src/services/capability-packages/package-manager.service.ts";
const documentationPath = "packages/server/src/services/capability-packages/package-documentation.service.ts";

const derived = {
  officialCatalogMain: packageManager.resolveCapabilityCatalogUrl("2.5.3", undefined, "main"),
  officialCatalogStaging: packageManager.resolveCapabilityCatalogUrl("2.5.3", undefined, "staging"),
  configuredOverride: packageManager.resolveCapabilityCatalogUrl("2.5.3", GITHUB_CATALOG_URL, "main"),
  previewOverlay: packageManager.resolvePreviewCatalogUrl("2.5.3", GITHUB_CATALOG_URL, true),
  releaseNotesUrl: packageManager.resolveCapabilityReleaseNotesUrl(GITHUB_CATALOG_URL),
  storeUrl: packageManager.resolveCapabilityReleaseNotesUrl(GITHUB_CATALOG_URL, "store.json"),
  artifactSourceIssue: packageManager.getCapabilityPackageArtifactSourceIssue({}, GITHUB_CATALOG_URL),
  artifactUrlAfterRewrite: packageManager.resolveCapabilityPackageArtifactUrl(
    { manifest: { id: "tavola", version: "0.1.0" }, artifact: { url: GITHUB_ARTIFACT_URL } },
    GITHUB_CATALOG_URL,
  ),
  iconUrlAfterRewrite: packageManager.resolveCapabilityPackageIconUrl(
    { manifest: { id: "tavola" }, iconUrl: "https://example.com/icon.png" },
    GITHUB_CATALOG_URL,
  ),
  documentationUrlAfterRewrite: packageManager.resolveCapabilityPackageDocumentationUrl(
    "https://github.com/example-owner/tavola-package/blob/main/docs/overview.md",
    GITHUB_CATALOG_URL,
  ),
};

async function lineOf(relativePath, pattern) {
  const filePath = path.join(engineDir, relativePath);
  const lines = (await readFile(filePath, "utf8")).split(/\r?\n/u);
  const index = lines.findIndex((line) => pattern.test(line));
  return index >= 0 ? index + 1 : null;
}

const docsSidecarRule = /context\.catalogUrl\.replace\(\/catalog\\\.json\$\/u, "docs\.json"\)/u;
const officialCatalogRule = /function isOfficialCatalogUrl\(url: string\): boolean/u;
const docsSidecarLine = (await lineOf(documentationPath, docsSidecarRule)) ?? 0;
const officialCatalogLine = (await lineOf(packageManagerPath, officialCatalogRule)) ?? 0;
const localDerivation = {
  documentationSidecarUrl: GITHUB_CATALOG_URL.replace(/catalog\.json$/u, "docs.json"),
  isOfficialCatalogUrl: false,
  note: `computed by the harness from the Engine source rule at ${documentationPath}:${docsSidecarLine} and ${packageManagerPath}:${officialCatalogLine}, not returned by the Engine`,
};

const citations = [
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /const MAX_REDIRECTS = 5;/u),
    rule: "safeFetch follows at most 5 redirects by default",
  },
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /Outbound request exceeded redirect limit/u),
    rule: "A redirect over the limit fails",
  },
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /if \(!policy\.allowLocal && addresses\.length === 0\)/u),
    rule: "A hostname that does not resolve to any address is refused before an env proxy can handle it",
  },
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /if \(allowedContentTypes\?\.length\)/u),
    rule: "safeFetch enforces the allowed response Content-Type list",
  },
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /Outbound response content type is not allowed/u),
    rule: "A response with a disallowed Content-Type fails",
  },
  {
    file: httpClientPath,
    line: await lineOf(httpClientPath, /function usesEnvProxy/u),
    rule: "The HTTP client follows NODE_USE_ENV_PROXY plus HTTPS_PROXY",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /const MAX_ARTIFACT_BYTES = 100 \* 1024 \* 1024;/u),
    rule: "Artifact response cap is 100 MiB",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /async function fetchBytes\(/u),
    rule: "Artifact downloads use safeFetch with HTTPS only and no Content-Type allowlist",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /function fetchCatalogDocument\(/u),
    rule: "Catalog and sidecar reads use fetchCatalogDocument",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /allowedContentTypes: \["application\/json", "text\/plain"\]/u),
    rule: "Catalog responses allow only application/json, text/plain, or no Content-Type",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /export function resolveCapabilityReleaseNotesUrl\(/u),
    rule: "notes.json and store.json are derived only when the catalog URL ends in /catalog.json",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, officialCatalogRule),
    rule: "Only the official raw catalog URLs are official. A custom override catalog URL is not official.",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /export function resolvePreviewCatalogUrl\(/u),
    rule: "An explicit catalog override disables the staging preview overlay URL",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /const CATALOG_URL = resolveCapabilityCatalogUrl\(\);/u),
    rule: "The catalog URL is fixed at startup from MARINARA_AGENT_CATALOG_URL or the release-derived official URL",
  },
  {
    file: packageManagerPath,
    line: await lineOf(
      packageManagerPath,
      /if \(compareCapabilityPackageVersions\(entry\.manifest\.version, installed\.version\) <= 0\) return \[\];/u,
    ),
    rule: "A catalog entry equal to or older than the installed version is not offered as a pending update",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /function assertNotDowngrade\(/u),
    rule: "Install refuses a catalog version older than the installed version",
  },
  {
    file: packageManagerPath,
    line: await lineOf(packageManagerPath, /assertNotDowngrade\(initiallyInstalled, manifest\.version\);/u),
    rule: "The catalog install path calls the downgrade refusal before it downloads an artifact",
  },
  {
    file: documentationPath,
    line: await lineOf(
      documentationPath,
      /policy: \{ allowedProtocols: \["https:"\], allowedOrigins: \[new URL\(url\)\.origin\], maxRedirects: 0 \}/u,
    ),
    rule: "Documentation sidecar reads refuse redirects",
  },
  {
    file: documentationPath,
    line: await lineOf(
      documentationPath,
      /allowedContentTypes: \["text\/plain", "text\/markdown", "application\/json"\]/u,
    ),
    rule: "Documentation sidecar reads allow only text or JSON Content-Types",
  },
  {
    file: documentationPath,
    line: await lineOf(documentationPath, docsSidecarRule),
    rule: "The docs.json sidecar URL is derived from the catalog URL",
  },
];

const catalogRejected =
  catalogAttempt.ok === false &&
  typeof catalogAttempt.error === "string" &&
  /content type is not allowed: application\/octet-stream/iu.test(catalogAttempt.error);

const result = {
  schemaVersion: 1,
  engine: {
    version: shared.APP_VERSION,
    capabilityApi: shared.supportedCapabilityApi,
    officialCatalogUrlForMainBuild: packageManager.resolveCapabilityCatalogUrl("2.5.3", undefined, "main"),
  },
  releaseAssetProbe: {
    repository: "cli/cli",
    tag: "v2.62.0",
    asset: "gh_2.62.0_checksums.txt",
    catalogAttempt,
    artifactAttempt,
    oversizeAttempt,
  },
  rawGitHubWorkaroundProbe: {
    catalogUrl: OFFICIAL_CATALOG_RAW_URL,
    attempt: rawCatalogAttempt,
  },
  docsSidecarProbe: {
    attempt: docsSidecarAttempt,
  },
  derivedUrls: derived,
  localDerivation,
  findings: {
    githubReleaseCatalogAccepted: catalogAttempt.ok === true,
    catalogRejectionReasonMatchesContentType: catalogRejected,
    githubReleaseArtifactAccepted:
      artifactAttempt.ok === true &&
      artifactAttempt.contentType === "application/octet-stream" &&
      artifactAttempt.finalUrlProtocol === "https:",
    artifactSizeCapEnforced: oversizeAttempt.ok === false,
    rawGitHubCatalogAccepted: rawCatalogAttempt.ok === true && rawCatalogAttempt.status === 200,
    docsSidecarRefusesRedirect: docsSidecarAttempt.ok === false,
    downgradeProtection:
      "An official catalog entry older than the installed version is not offered in updates/pending, and install refuses the downgrade.",
    workaround:
      "Host catalog.json through raw.githubusercontent.com on a branch, tag, or commit (text/plain, no redirect), and keep the ZIP as a GitHub Release asset (application/octet-stream is accepted for artifacts).",
  },
  citations: citations.map((entry) => ({ ...entry, line: entry.line ?? 0 })),
};

await writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
console.log(
  `GitHub Release probe: catalogAccepted=${result.findings.githubReleaseCatalogAccepted} artifactAccepted=${result.findings.githubReleaseArtifactAccepted} rawCatalogAccepted=${result.findings.rawGitHubCatalogAccepted}`,
);
