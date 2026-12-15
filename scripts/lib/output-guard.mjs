import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const STAGING_MARKER_NAME = ".tavola-staging-dir";
const STAGING_MARKER_TEXT = "tavola staging directory\n";

function compareKey(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSamePath(left, right) {
  return compareKey(left) === compareKey(right);
}

function isInsidePath(child, parent) {
  const relative = path.relative(compareKey(parent), compareKey(child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function lstatMaybe(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
}

async function canonicalize(target) {
  const suffix = [];
  let current = path.resolve(target);
  while (!(await lstatMaybe(current))) {
    const parent = path.dirname(current);
    if (parent === current) return current;
    suffix.unshift(path.basename(current));
    current = parent;
  }
  let resolved = await realpath(current);
  for (const part of suffix) resolved = path.join(resolved, part);
  return path.resolve(resolved);
}

async function assertAllowedPath(canonicalTarget, canonicalRoot, canonicalDefault, label) {
  if (path.dirname(canonicalTarget) === canonicalTarget) {
    throw new Error(`Refusing to use the ${label}: the path is a filesystem root.`);
  }
  if (isSamePath(canonicalTarget, canonicalRoot)) {
    throw new Error(`Refusing to use the ${label}: the path is the repository root.`);
  }
  if (isInsidePath(canonicalRoot, canonicalTarget)) {
    throw new Error(`Refusing to use the ${label}: the path contains the repository root.`);
  }
  if (isInsidePath(canonicalTarget, canonicalRoot) && !isSamePath(canonicalTarget, canonicalDefault)) {
    throw new Error(
      `Refusing to use the ${label}: only the default output directory inside the repository is allowed.`,
    );
  }
}

export async function assertSafeOutputDir({
  targetDir,
  rootDir,
  defaultDir,
  markerName = STAGING_MARKER_NAME,
  label = "output directory",
}) {
  if (typeof targetDir !== "string" || targetDir.trim().length === 0) {
    throw new Error(`The ${label} must not be empty.`);
  }
  const requested = path.resolve(targetDir);
  if (path.dirname(requested) === requested) {
    throw new Error(`Refusing to use the ${label}: the path is a filesystem root.`);
  }
  if (!(await lstatMaybe(rootDir))) {
    throw new Error(`Refusing to use the ${label}: the repository root does not exist.`);
  }
  const canonicalRoot = await realpath(rootDir);
  const canonicalDefault = await canonicalize(defaultDir);
  const canonicalTarget = await canonicalize(requested);
  const requestedInfo = await lstatMaybe(requested);
  if (requestedInfo?.isSymbolicLink()) {
    throw new Error(`Refusing to use the ${label}: the path is a symbolic link or junction.`);
  }
  await assertAllowedPath(canonicalTarget, canonicalRoot, canonicalDefault, label);
  const isDefault = isSamePath(canonicalTarget, canonicalDefault);
  const info = await lstatMaybe(canonicalTarget);
  if (!info) {
    let ancestor = path.dirname(canonicalTarget);
    while (!(await lstatMaybe(ancestor))) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    const ancestorInfo = await lstatMaybe(ancestor);
    if (ancestorInfo && !ancestorInfo.isDirectory()) {
      throw new Error(`Refusing to use the ${label}: a parent path is not a directory.`);
    }
    return { targetDir: canonicalTarget, exists: false, isDefault, marked: false };
  }
  if (info.isSymbolicLink()) {
    throw new Error(`Refusing to use the ${label}: the path is a symbolic link or junction.`);
  }
  if (!info.isDirectory()) {
    throw new Error(`Refusing to use the ${label}: the path is not a directory.`);
  }
  if (isDefault) {
    return { targetDir: canonicalTarget, exists: true, isDefault, marked: false };
  }
  const entries = await readdir(canonicalTarget, { withFileTypes: true });
  const markerEntry = entries.find((entry) => entry.name === markerName);
  let marked = false;
  if (markerEntry?.isFile()) {
    const markerText = await readFile(path.join(canonicalTarget, markerName), "utf8").catch(() => "");
    marked = markerText === STAGING_MARKER_TEXT;
  }
  if (entries.length === 0) {
    return { targetDir: canonicalTarget, exists: true, isDefault, marked: false };
  }
  if (!marked) {
    throw new Error(
      `Refusing to use the ${label}: the directory is not empty and was not created by this script.`,
    );
  }
  return { targetDir: canonicalTarget, exists: true, isDefault, marked: true };
}

export async function prepareOutputDir(options) {
  const info = await assertSafeOutputDir(options);
  await rm(info.targetDir, { recursive: true, force: true });
  await mkdir(info.targetDir, { recursive: true });
  if (!info.isDefault) {
    await writeFile(
      path.join(info.targetDir, options.markerName ?? STAGING_MARKER_NAME),
      STAGING_MARKER_TEXT,
      "utf8",
    );
  }
  return info;
}
