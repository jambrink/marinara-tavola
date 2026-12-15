import { createHash } from "node:crypto";

export const DEFAULT_RELEASE_OWNER = "jambrink";
export const DEFAULT_RELEASE_REPO = "marinara-tavola";
export const DEFAULT_RELEASE_BRANCH = "catalog";
export const DEFAULT_OFFICIAL_CATALOG_URL =
  "https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/catalog/v2/catalog.json";

function normalizeIdentifier(label, value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new Error(`${label} must not be empty.`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(trimmed)) {
    throw new Error(`${label} contains unsupported characters.`);
  }
  return trimmed;
}

export function resolveReleaseConfig({
  version,
  id = "tavola",
  tag,
  owner,
  repo,
  branch,
  mirror,
  env = process.env,
}) {
  const releaseVersion = normalizeIdentifier("Release version", version);
  const expectedTag = `v${releaseVersion}`;
  const resolvedTag = normalizeIdentifier("Release tag", tag ?? env.TAVOLA_RELEASE_TAG ?? expectedTag);
  if (resolvedTag !== expectedTag) {
    throw new Error(`Release tag ${resolvedTag} must equal ${expectedTag}.`);
  }
  const resolvedOwner = normalizeIdentifier(
    "Release owner",
    owner ?? env.TAVOLA_RELEASE_OWNER ?? DEFAULT_RELEASE_OWNER,
  );
  const resolvedRepo = normalizeIdentifier(
    "Release repository",
    repo ?? env.TAVOLA_RELEASE_REPO ?? DEFAULT_RELEASE_REPO,
  );
  const resolvedBranch = normalizeIdentifier(
    "Catalog branch",
    branch ?? env.TAVOLA_RELEASE_BRANCH ?? DEFAULT_RELEASE_BRANCH,
  );
  const resolvedMirror = (
    mirror ??
    env.TAVOLA_RELEASE_MIRROR ??
    env.TAVOLA_CATALOG_MIRROR ??
    DEFAULT_OFFICIAL_CATALOG_URL
  ).trim();
  if (!resolvedMirror) throw new Error("The mirror catalog source must not be empty.");
  const artifactBaseUrl = `https://github.com/${resolvedOwner}/${resolvedRepo}/releases/download/${resolvedTag}`;
  const catalogUrl = `https://raw.githubusercontent.com/${resolvedOwner}/${resolvedRepo}/${resolvedBranch}/catalog.json`;
  const artifactName = `${id}-${releaseVersion}.zip`;
  const artifactUrl = `${artifactBaseUrl}/${artifactName}`;
  return {
    id,
    version: releaseVersion,
    tag: resolvedTag,
    owner: resolvedOwner,
    repo: resolvedRepo,
    branch: resolvedBranch,
    mirrorSource: resolvedMirror,
    artifactBaseUrl,
    artifactName,
    artifactUrl,
    catalogUrl,
  };
}

export function parseReleasePrepareArgs(argv, env = process.env) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!["--tag", "--mirror", "--owner", "--repo", "--branch", "--out"].includes(arg)) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
    const key = arg.slice(2);
    options[key] = value;
    index += 1;
  }
  return { ...options, env };
}

export function releaseChecksumLines(files) {
  const sorted = [...files].sort((left, right) => left.name.localeCompare(right.name));
  return sorted
    .map((file) => `${createHash("sha256").update(file.data).digest("hex")}  ${file.name}\n`)
    .join("");
}
