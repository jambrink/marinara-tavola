// Fresh per-run evidence directory enforcement and an atomic artifact manifest.
//
// The runner refuses any non-empty evidence directory — whether explicitly
// supplied or defaulted — and never deletes existing evidence. After the run
// it discovers the actual current-run files (including nested evidence and
// failure artifacts) without following symbolic links outside the evidence
// root, and writes platform-artifacts.json atomically (temp file then rename)
// with per-file sizes and SHA-256 hashes. The manifest is written on failed
// runs too, so a partial run still leaves a consistent record of what exists.

import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const ARTIFACT_MANIFEST_NAME = "platform-artifacts.json";

// Ensures the evidence directory is usable for a fresh run. Any existing
// directory with entries is refused, regardless of whether the path was
// explicitly supplied or defaulted: a reused work directory must not silently
// mix stale artifacts into a new run. The runner never deletes existing
// evidence. Returns { created }.
export async function ensureFreshEvidenceDir(evidenceDir) {
  let entries;
  try {
    entries = await readdir(evidenceDir);
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
    await mkdir(evidenceDir, { recursive: true });
    return { created: true };
  }
  if (entries.length > 0) {
    throw new Error(
      `Evidence directory is not empty (${entries.length} entries): ${evidenceDir}. ` +
        "Use a fresh directory; the runner never deletes existing evidence.",
    );
  }
  return { created: false };
}

// Recursively lists files below the evidence root. Symbolic links are recorded
// as links and never followed, so a link cannot pull files from outside the
// evidence root into the manifest.
async function walkEvidenceEntries(current, prefix, files) {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(current, entry.name);
    if (entry.isSymbolicLink()) {
      const stats = await lstat(full).catch(() => null);
      files.push({ path: relative, kind: "symlink", size: stats?.size ?? 0, sha256: null });
      continue;
    }
    if (entry.isDirectory()) {
      await walkEvidenceEntries(full, relative, files);
    } else if (entry.isFile()) {
      const data = await readFile(full);
      files.push({
        path: relative,
        kind: "file",
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      });
    }
  }
}

export async function discoverEvidenceFiles(evidenceDir) {
  const files = [];
  await walkEvidenceEntries(evidenceDir, "", files);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

// Atomically writes a JSON file: temp file in the same directory, then rename.
// A reader never observes a partially written file.
export async function writeJsonAtomic(filePath, value) {
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.tmp`);
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temp, filePath);
  return filePath;
}

// Builds the artifact manifest from the files actually present in the evidence
// directory. The manifest excludes itself (its own hash would be unstable).
export async function buildArtifactManifest(evidenceDir, { generatedAt, status, tier }) {
  const files = await discoverEvidenceFiles(evidenceDir);
  const entries = files.filter((entry) => entry.path !== ARTIFACT_MANIFEST_NAME);
  return {
    schemaVersion: 1,
    generatedAt,
    status,
    ...(tier ? { tier } : {}),
    fileCount: entries.length,
    totalBytes: entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
    files: entries,
  };
}

export async function writeArtifactManifest(evidenceDir, manifest) {
  const target = path.join(evidenceDir, ARTIFACT_MANIFEST_NAME);
  await writeJsonAtomic(target, manifest);
  return target;
}
