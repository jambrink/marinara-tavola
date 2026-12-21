import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertSafeOutputDir, prepareOutputDir } from "./lib/output-guard.mjs";
import { parseReleasePrepareArgs, releaseChecksumLines, resolveReleaseConfig } from "./lib/release.mjs";
import { validateCatalogShape } from "./lib/schema.mjs";
import { manifestMeta } from "../src/manifest-meta.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveReleaseOut(options) {
  const selected = options.out ?? options.env?.TAVOLA_RELEASE_OUT ?? "release";
  if (typeof selected !== "string" || selected.trim().length === 0) {
    throw new Error("The release output directory must not be empty.");
  }
  return path.resolve(ROOT, selected);
}

async function main() {
  const options = parseReleasePrepareArgs(process.argv.slice(2));
  const config = resolveReleaseConfig({ version: manifestMeta.version, id: manifestMeta.id, ...options });
  const releaseDir = resolveReleaseOut(options);
  const guardOptions = {
    targetDir: releaseDir,
    rootDir: ROOT,
    defaultDir: path.join(ROOT, "release"),
    label: "release output directory",
  };
  await assertSafeOutputDir(guardOptions);
  const buildDir = await mkdtemp(path.join(os.tmpdir(), "tavola-release-build-"));
  try {
    const buildResult = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "build.mjs"),
        "--base-url",
        config.artifactBaseUrl,
        "--catalog-url",
        config.catalogUrl,
        "--mirror",
        config.mirrorSource,
        "--out",
        buildDir,
      ],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (buildResult.status !== 0) {
      throw new Error("Release build failed.");
    }
    const catalogSource = path.join(buildDir, "catalog.json");
    const archiveSource = path.join(buildDir, config.artifactName);
    const catalogBytes = await readFile(catalogSource);
    const archiveBytes = await readFile(archiveSource);
    const catalog = JSON.parse(catalogBytes.toString("utf8"));
    const errors = validateCatalogShape(catalog, { strictPackageId: config.id });
    if (errors.length > 0) throw new Error(`Catalog validation failed:\n${errors.join("\n")}`);
    const tavolaEntry = catalog.packages.find((entry) => entry.manifest.id === config.id);
    if (!tavolaEntry) throw new Error(`The release catalog has no ${config.id} entry.`);
    if (catalog.provenance?.url !== config.catalogUrl) {
      throw new Error("The release catalog provenance URL does not match the catalog URL.");
    }
    if (tavolaEntry.artifact.url !== config.artifactUrl) {
      throw new Error("The release catalog artifact URL does not match the release asset URL.");
    }
    const archiveSha = createHash("sha256").update(archiveBytes).digest("hex");
    if (tavolaEntry.artifact.sha256 !== archiveSha || tavolaEntry.artifact.bytes !== archiveBytes.length) {
      throw new Error("The release catalog artifact hash does not match the release ZIP.");
    }

    await prepareOutputDir(guardOptions);
    await copyFile(archiveSource, path.join(releaseDir, config.artifactName));
    await copyFile(catalogSource, path.join(releaseDir, "catalog.json"));
    const checksums = releaseChecksumLines([
      { name: "catalog.json", data: catalogBytes },
      { name: config.artifactName, data: archiveBytes },
    ]);
    await writeFile(path.join(releaseDir, "SHA256SUMS"), checksums, "utf8");
    console.log(`Prepared release ${config.tag} for ${config.owner}/${config.repo}`);
    console.log(`Catalog URL ${config.catalogUrl}`);
    console.log(`Artifact URL ${config.artifactUrl}`);
    console.log(`Artifact sha256=${archiveSha} bytes=${archiveBytes.length}`);
    console.log(`Release directory ${releaseDir}`);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
