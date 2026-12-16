// Raw response retention for the model evaluation CLI.
// Raw text goes only to the directory given by --retain-raw.

import { randomBytes } from "node:crypto";
import { lstat, mkdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  isFilesystemRoot,
  isPathInsideOrEqual,
  isUncOrDevicePath,
  rawProbeFileNames,
  REPO_ROOT,
  sanitizeRawLabel,
} from "./evaluate.mjs";

export const RAW_INDEX_FILE_NAME = "index.json";
export const RAW_DIR_MODE = 0o700;
export const RAW_FILE_MODE = 0o600;

// Resolved index paths that this process created. Only these files may be
// replaced by a later index update.
const rawIndexCreatedThisRun = new Set();

function indexKey(indexPath) {
  const resolved = path.resolve(indexPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

// Resolves links and Windows 8.3 short names for a path that may not exist yet.
// The missing tail is appended to the real path of the nearest existing ancestor.
export async function realPathAllowMissing(target) {
  const resolved = path.resolve(target);
  const tail = [];
  let current = resolved;
  while (true) {
    try {
      const realAncestor = await realpath(current);
      return tail.length === 0 ? realAncestor : path.join(realAncestor, ...tail.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    tail.push(path.basename(current));
    current = parent;
  }
}

// Refuses output paths that resolve inside the repository, by lexical path and
// by the real path of the nearest existing ancestor. Case-insensitive on Windows.
export async function assertOutputOutsideRepository(target, options = {}) {
  const resolved = path.resolve(target);
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const realTarget = await realPathAllowMissing(resolved);
  const realRepo = await realPathAllowMissing(repoRoot);
  if (isPathInsideOrEqual(resolved, repoRoot) || isPathInsideOrEqual(realTarget, realRepo)) {
    throw new Error("The output file must be outside the repository directory.");
  }
  return resolved;
}

async function refuseInsideRealPaths(dir, options) {
  const realRaw = await realPathAllowMissing(dir);
  if (isFilesystemRoot(realRaw)) {
    throw new Error("--retain-raw must not be a filesystem root.");
  }
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  if (repoRoot) {
    const realRepo = await realPathAllowMissing(repoRoot);
    if (isPathInsideOrEqual(realRaw, realRepo) || isPathInsideOrEqual(realRepo, realRaw)) {
      throw new Error("--retain-raw must be outside the repository directory.");
    }
  }
  if (options.outDir) {
    const realOut = await realPathAllowMissing(options.outDir);
    if (isPathInsideOrEqual(realRaw, realOut) || isPathInsideOrEqual(realOut, realRaw)) {
      throw new Error("--retain-raw must be outside the --out report directory.");
    }
  }
}

// Creates the raw directory when missing and refuses when it is not a directory,
// when it is a symbolic link or junction, when it is a filesystem root, when
// its real path is inside or is an ancestor of the repository or the report
// directory, or when a target file already exists.
// Existing files are never overwritten.
export async function prepareRawRetentionDir(dir, targetFileNames = [], options = {}) {
  if (isUncOrDevicePath(dir)) {
    throw new Error("--retain-raw must not be a UNC or device path.");
  }
  const resolved = path.resolve(dir);
  if (isUncOrDevicePath(resolved)) {
    throw new Error("--retain-raw must not be a UNC or device path.");
  }
  if (isFilesystemRoot(resolved)) {
    throw new Error("--retain-raw must not be a filesystem root.");
  }
  let linkInfo = null;
  try {
    linkInfo = await lstat(resolved);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (linkInfo && linkInfo.isSymbolicLink()) {
    throw new Error("--retain-raw must not be a symbolic link or junction.");
  }
  let info = null;
  try {
    info = await stat(resolved);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (info && !info.isDirectory()) {
    throw new Error("--retain-raw path exists and is not a directory.");
  }
  await refuseInsideRealPaths(resolved, options);
  if (!info) await mkdir(resolved, { recursive: true, mode: RAW_DIR_MODE });
  await refuseInsideRealPaths(resolved, options);
  const names = [...targetFileNames, RAW_INDEX_FILE_NAME];
  for (const name of names) {
    if (await pathExists(path.join(resolved, name))) {
      throw new Error(`Refusing to overwrite existing raw retention file: ${name}`);
    }
  }
  return resolved;
}

function rawText(value) {
  return typeof value === "string" ? value : null;
}

export async function writeRawRetentionProbe(dir, input) {
  const names = rawProbeFileNames(input.index);
  const raw = input.raw ?? {};
  const firstText = rawText(raw.first);
  const repairText = rawText(raw.repair);
  const files = { first: null, repair: null };
  const bytes = { first: null, repair: null };
  if (firstText !== null) {
    await writeFile(path.join(dir, names.first), firstText, {
      encoding: "utf8",
      flag: "wx",
      mode: RAW_FILE_MODE,
    });
    files.first = names.first;
    bytes.first = Buffer.byteLength(firstText, "utf8");
  }
  if (repairText !== null) {
    await writeFile(path.join(dir, names.repair), repairText, {
      encoding: "utf8",
      flag: "wx",
      mode: RAW_FILE_MODE,
    });
    files.repair = names.repair;
    bytes.repair = Buffer.byteLength(repairText, "utf8");
  }
  return {
    index: Number.isInteger(input.index) && input.index >= 0 ? input.index : 0,
    promptId: sanitizeRawLabel(input.promptId, 80),
    mode: sanitizeRawLabel(input.mode, 20),
    files,
    bytes,
    truncated: {
      first: raw.truncated?.first === true,
      repair: raw.truncated?.repair === true,
    },
  };
}

// Refuses to replace an index that is a link, is not a regular file, or was not
// created by this run.
async function assertIndexReplaceable(indexPath) {
  let info = null;
  try {
    info = await lstat(indexPath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile() || !rawIndexCreatedThisRun.has(indexKey(indexPath))) {
    throw new Error("Refusing to overwrite an existing raw retention index that this run did not create.");
  }
}

const RENAME_ATTEMPTS = 4;

export async function writeRawRetentionIndex(dir, entries, ops = {}) {
  const renameFile = ops.rename ?? rename;
  const resolvedDir = path.resolve(dir);
  const indexPath = path.join(resolvedDir, RAW_INDEX_FILE_NAME);
  const payload = { probes: entries };
  const tempPath = path.join(resolvedDir, `.index-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  await assertIndexReplaceable(indexPath);
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: RAW_FILE_MODE,
  });
  try {
    await assertIndexReplaceable(indexPath);
    // Windows can refuse a rename for a short time while another process
    // (for example a file indexer) has the target open. Retry a few times.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await renameFile(tempPath, indexPath);
        break;
      } catch (error) {
        const transient = ["EPERM", "EACCES", "EBUSY"].includes(error?.code);
        if (!transient || attempt >= RENAME_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
        await assertIndexReplaceable(indexPath);
      }
    }
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
  rawIndexCreatedThisRun.add(indexKey(indexPath));
}
