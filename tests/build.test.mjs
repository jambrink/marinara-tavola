import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../scripts/lib/args.mjs";
import { sha256Hex } from "../scripts/lib/hash.mjs";
import { createDeterministicZip } from "../scripts/lib/zip.mjs";
import { walkFiles } from "../scripts/lib/walk.mjs";
import { assertSafeOutputDir, prepareOutputDir, STAGING_MARKER_NAME } from "../scripts/lib/output-guard.mjs";
import { platformBuildDir, PINNED_ENGINE_COMMIT } from "../scripts/platform/support.mjs";
import {
  buildCatalog,
  normalizeCatalogBaseUrl,
  normalizeCatalogUrl,
  mirrorPreservesEntries,
  validateMirrorDocument,
} from "../scripts/lib/catalog.mjs";
import { parseReleasePrepareArgs, resolveReleaseConfig } from "../scripts/lib/release.mjs";
import { scanForSecrets } from "../scripts/platform/secrets-scan.mjs";
import { validateCatalogShape, validateManifestShape } from "../scripts/lib/schema.mjs";
import { CAPABILITY_API_MINOR, manifestMeta } from "../src/manifest-meta.mjs";
import { sha256 } from "./hash.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function snapshotTree(directory, prefix = "") {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return prefix ? [] : null;
  }
  const rows = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      rows.push(...(await snapshotTree(full, relative)));
    } else if (entry.isFile()) {
      const info = await stat(full);
      rows.push([relative, info.mtimeMs, sha256(await readFile(full))]);
    }
  }
  return rows.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
}

function cleanReleaseEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("TAVOLA_RELEASE_") || key === "TAVOLA_CATALOG_MIRROR" || key === "TAVOLA_BUILD_OUT") {
      delete env[key];
    }
  }
  return env;
}

function fakeManifest(id = "tavola", version = "0.1.0") {
  const { catalogGeneratedAt: _ignored, ...base } = manifestMeta;
  const files = [
    { path: "agents.json", sha256: "a".repeat(64), bytes: 10 },
    { path: "assets/tavola-tab.png", sha256: "b".repeat(64), bytes: 20 },
    { path: "client.js", sha256: "c".repeat(64), bytes: 30 },
    { path: "server.mjs", sha256: "d".repeat(64), bytes: 40 },
  ];
  return {
    ...base,
    id,
    version,
    files,
    contributions: {
      ...base.contributions,
      homeBrowserTab: { ...base.contributions.homeBrowserTab },
    },
  };
}

test("package icon is a valid PNG and capability API minor is one constant", async () => {
  const icon = await readFile(path.join(ROOT, "assets", "tavola-tab.png"));
  assert.deepEqual([...icon.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(CAPABILITY_API_MINOR, 869);
  assert.equal(manifestMeta.capabilityApi.minor, CAPABILITY_API_MINOR);
  assert.equal(manifestMeta.capabilityApi.major, 1);
});

test("manifest declares the minimum Capability API and Engine versions the code uses", () => {
  // CP1 migrated all routes to api.registerRoutes (1.866) with parsed query and
  // body on handlers (1.868) and declares 1.869 for the media-route seam used by
  // later checkpoints. The manifest must not declare less than the code needs.
  assert.ok(
    CAPABILITY_API_MINOR >= 869,
    `Capability API minor ${CAPABILITY_API_MINOR} is below the 869 the route migration needs`,
  );
  assert.equal(manifestMeta.capabilityApi.minor, CAPABILITY_API_MINOR);
  assert.equal(manifestMeta.engine.min, "2.5.4");
  assert.equal(manifestMeta.builtAgainst.engineVersion, "2.5.4");
  assert.equal(manifestMeta.builtAgainst.engineCommit, "1d64edd2b2a1d78143671fb9532148bdf0076de1");
  // The platform proof pin and the manifest baseline must name the same commit.
  assert.equal(PINNED_ENGINE_COMMIT, manifestMeta.builtAgainst.engineCommit);
});

test("deterministic zip output is repeatable and readable by Expand-Archive", async () => {
  const entries = [
    { path: "z.txt", data: Buffer.from("last entry\n") },
    { path: "a/one.txt", data: Buffer.from("first entry\n") },
    { path: "manifest.json", data: Buffer.from('{"a":1}\n') },
  ];
  const first = createDeterministicZip(entries);
  const second = createDeterministicZip([...entries].reverse());
  assert.deepEqual(first, second);
  assert.throws(() => createDeterministicZip([{ path: "../escape", data: Buffer.from("x") }]));
  assert.throws(() =>
    createDeterministicZip([
      { path: "same.txt", data: Buffer.from("a") },
      { path: "same.txt", data: Buffer.from("b") },
    ]),
  );

  if (process.platform !== "win32") return;
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-zip-"));
  try {
    const zipPath = path.join(dir, "test.zip");
    const outDir = path.join(dir, "out");
    await import("node:fs/promises").then(({ writeFile, mkdir }) =>
      writeFile(zipPath, first).then(() => mkdir(outDir)),
    );
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Expand-Archive -LiteralPath $env:TAVOLA_TEST_ZIP -DestinationPath $env:TAVOLA_TEST_OUT -Force",
      ],
      {
        env: { ...process.env, TAVOLA_TEST_ZIP: zipPath, TAVOLA_TEST_OUT: outDir },
        stdio: "pipe",
      },
    );
    assert.equal(await readFile(path.join(outDir, "a", "one.txt"), "utf8"), "first entry\n");
    assert.equal(await readFile(path.join(outDir, "z.txt"), "utf8"), "last entry\n");
    assert.equal(await readFile(path.join(outDir, "manifest.json"), "utf8"), '{"a":1}\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("manifest and catalog shapes match the Engine schema rules", () => {
  const manifest = fakeManifest();
  assert.deepEqual(validateManifestShape(manifest), []);

  const broken = structuredClone(manifest);
  broken.files = broken.files.filter((file) => file.path !== "assets/tavola-tab.png");
  assert.ok(validateManifestShape(broken).some((message) => message.includes("iconPaths")));

  const badVersion = structuredClone(manifest);
  badVersion.version = "1.0";
  assert.ok(validateManifestShape(badVersion).some((message) => message.includes("version")));

  const extraKey = { ...manifest, unexpected: true };
  assert.ok(validateManifestShape(extraKey).some((message) => message.includes("unknown key")));

  const archive = Buffer.from("zip bytes");
  const catalog = buildCatalog({
    meta: manifestMeta,
    manifest,
    archiveBytes: archive.length,
    archiveSha256: sha256(archive),
    baseUrl: "https://example.com/tavola/",
  });
  assert.deepEqual(validateCatalogShape(catalog), []);
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.provenance.kind, "custom");
  assert.equal(catalog.provenance.url, "https://example.com/tavola/catalog.json");
  assert.equal(catalog.packages.length, 1);
  assert.equal(catalog.packages[0].manifest.id, "tavola");
  assert.equal(catalog.packages[0].artifact.url, "https://example.com/tavola/tavola-0.1.0.zip");
  assert.equal(catalog.packages[0].artifact.sha256, sha256(archive));
  assert.equal(catalog.packages[0].artifact.bytes, archive.length);
  assert.equal(catalog.provenance.kind, "custom");
});

test("catalog base URLs require https and reject credentials", () => {
  assert.equal(normalizeCatalogBaseUrl("https://example.com/tavola/"), "https://example.com/tavola");
  assert.throws(() => normalizeCatalogBaseUrl("http://example.com/tavola"), /https/);
  assert.throws(() => normalizeCatalogBaseUrl("ftp://example.com/tavola"), /https/);
  assert.throws(() => normalizeCatalogBaseUrl("https://user:pass@example.com/tavola"), /credentials/);
  assert.throws(() => normalizeCatalogBaseUrl("https://example.com/tavola?x=1"), /query/);
  assert.throws(() => normalizeCatalogBaseUrl(""), /empty/);
});

test("catalog provenance URL can differ from the artifact base URL", () => {
  const manifest = fakeManifest();
  const archive = Buffer.from("release zip bytes");
  const baseUrl = "https://github.com/owner/repo/releases/download/v0.1.0";
  const catalogUrl = "https://raw.githubusercontent.com/owner/repo/catalog/catalog.json";
  const catalog = buildCatalog({
    meta: manifestMeta,
    manifest,
    archiveBytes: archive.length,
    archiveSha256: sha256(archive),
    baseUrl,
    catalogUrl,
  });
  assert.deepEqual(validateCatalogShape(catalog), []);
  assert.equal(catalog.provenance.url, catalogUrl);
  assert.equal(catalog.packages[0].artifact.url, `${baseUrl}/tavola-0.1.0.zip`);
  assert.equal(
    buildCatalog({
      meta: manifestMeta,
      manifest,
      archiveBytes: archive.length,
      archiveSha256: sha256(archive),
      baseUrl: "https://example.com/tavola",
    }).provenance.url,
    "https://example.com/tavola/catalog.json",
  );
  assert.equal(
    normalizeCatalogUrl("https://raw.githubusercontent.com/owner/repo/catalog/catalog.json"),
    "https://raw.githubusercontent.com/owner/repo/catalog/catalog.json",
  );
  assert.throws(() => normalizeCatalogUrl("http://example.com/catalog.json"), /https/);
  assert.throws(() => normalizeCatalogUrl("https://user:pass@example.com/catalog.json"), /credentials/);
  assert.throws(() => normalizeCatalogUrl("not a url"), /valid URL/);
  assert.throws(() => normalizeCatalogUrl(""), /empty/);
});

test("release configuration uses defaults and validates the tag", () => {
  const config = resolveReleaseConfig({ version: "0.1.0", id: "tavola", env: {} });
  assert.equal(config.owner, "jambrink");
  assert.equal(config.repo, "marinara-tavola");
  assert.equal(config.branch, "catalog");
  assert.equal(config.tag, "v0.1.0");
  assert.equal(
    config.catalogUrl,
    "https://raw.githubusercontent.com/jambrink/marinara-tavola/catalog/catalog.json",
  );
  assert.equal(
    config.artifactUrl,
    "https://github.com/jambrink/marinara-tavola/releases/download/v0.1.0/tavola-0.1.0.zip",
  );
  const overridden = resolveReleaseConfig({
    version: "0.1.0",
    id: "tavola",
    owner: "other-owner",
    repo: "other-repo",
    branch: "release-catalog",
    env: {},
  });
  assert.equal(
    overridden.catalogUrl,
    "https://raw.githubusercontent.com/other-owner/other-repo/release-catalog/catalog.json",
  );
  assert.throws(
    () => resolveReleaseConfig({ version: "0.1.0", tag: "v0.3.0-beta.12", env: {} }),
    /must equal v0\.1\.0/,
  );
});

async function writeMirrorFixture(dir) {
  const mirrorPath = path.join(dir, "mirror.json");
  const otherManifest = { ...fakeManifest("other-pkg", "2.3.4"), legacyDataFolders: ["legacy-data"] };
  const otherEntry = {
    manifest: otherManifest,
    category: "misc",
    artifact: {
      url: "https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/artifacts/other-pkg-2.3.4.zip",
      sha256: "e".repeat(64),
      bytes: 12345,
    },
  };
  await writeFile(
    mirrorPath,
    JSON.stringify({ schemaVersion: 1, generatedAt: "2026-01-01T00:00:00.000Z", packages: [otherEntry] }),
    "utf8",
  );
  return { mirrorPath, otherEntry };
}

test("release:prepare writes deterministic release assets from a mirror file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-release-"));
  try {
    const { mirrorPath, otherEntry } = await writeMirrorFixture(dir);
    const env = cleanReleaseEnv();
    const releaseDir = path.join(dir, "release-out");
    const run = () =>
      execFileSync(
        process.execPath,
        [
          "scripts/release-prepare.mjs",
          "--tag",
          "v0.3.0-beta.12",
          "--mirror",
          mirrorPath,
          "--owner",
          "jambrink",
          "--repo",
          "marinara-tavola",
          "--branch",
          "catalog",
          "--out",
          releaseDir,
        ],
        { cwd: ROOT, env, encoding: "utf8" },
      );
    run();
    const firstCatalog = await readFile(path.join(releaseDir, "catalog.json"));
    const firstZip = await readFile(path.join(releaseDir, "tavola-0.3.0-beta.12.zip"));
    const firstSums = await readFile(path.join(releaseDir, "SHA256SUMS"), "utf8");
    run();
    assert.deepEqual(await readFile(path.join(releaseDir, "catalog.json")), firstCatalog);
    assert.deepEqual(await readFile(path.join(releaseDir, "tavola-0.3.0-beta.12.zip")), firstZip);
    assert.equal(await readFile(path.join(releaseDir, "SHA256SUMS"), "utf8"), firstSums);
    const catalog = JSON.parse(firstCatalog.toString("utf8"));
    assert.equal(
      catalog.provenance.url,
      "https://raw.githubusercontent.com/jambrink/marinara-tavola/catalog/catalog.json",
    );
    assert.equal(
      catalog.packages.find((entry) => entry.manifest.id === "tavola").artifact.url,
      "https://github.com/jambrink/marinara-tavola/releases/download/v0.3.0-beta.12/tavola-0.3.0-beta.12.zip",
    );
    const mir = catalog.packages.find((entry) => entry.manifest.id === "other-pkg");
    assert.equal(JSON.stringify(mir), JSON.stringify(otherEntry));
    assert.equal(
      firstSums,
      `${sha256(firstCatalog)}  catalog.json\n${sha256(firstZip)}  tavola-0.3.0-beta.12.zip\n`,
    );
    assert.equal(
      catalog.packages.find((entry) => entry.manifest.id === "tavola").artifact.sha256,
      sha256(firstZip),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("build and release tests write only to --out and leave the real output directories unchanged", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-no-touch-"));
  try {
    const { mirrorPath } = await writeMirrorFixture(dir);
    const realDistBefore = await snapshotTree(path.join(ROOT, "dist"));
    const realReleaseBefore = await snapshotTree(path.join(ROOT, "release"));
    execFileSync(process.execPath, ["scripts/build.mjs", "--out", path.join(dir, "build-out")], {
      cwd: ROOT,
      env: cleanReleaseEnv(),
      encoding: "utf8",
    });
    execFileSync(
      process.execPath,
      [
        "scripts/release-prepare.mjs",
        "--tag",
        "v0.3.0-beta.12",
        "--mirror",
        mirrorPath,
        "--owner",
        "jambrink",
        "--repo",
        "marinara-tavola",
        "--branch",
        "catalog",
        "--out",
        path.join(dir, "release-out"),
      ],
      { cwd: ROOT, env: cleanReleaseEnv(), encoding: "utf8" },
    );
    assert.deepEqual(await snapshotTree(path.join(ROOT, "dist")), realDistBefore);
    assert.deepEqual(await snapshotTree(path.join(ROOT, "release")), realReleaseBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("output guard refuses repository paths, roots, files, and unrelated non-empty directories", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-guard-"));
  const distBefore = await snapshotTree(path.join(ROOT, "dist"));
  const releaseBefore = await snapshotTree(path.join(ROOT, "release"));
  try {
    const options = {
      rootDir: ROOT,
      defaultDir: path.join(ROOT, "release"),
      label: "release output directory",
    };
    const refusedTargets = [
      ".",
      ROOT,
      "..",
      path.dirname(ROOT),
      path.join(ROOT, "dist"),
      path.join(ROOT, "dist", "package"),
      path.join(ROOT, "src"),
      path.parse(ROOT).root,
    ];
    for (const target of refusedTargets) {
      await assert.rejects(assertSafeOutputDir({ ...options, targetDir: target }));
      await assert.rejects(prepareOutputDir({ ...options, targetDir: target }));
    }
    const unrelated = path.join(dir, "unrelated");
    await mkdir(unrelated, { recursive: true });
    await writeFile(path.join(unrelated, "sentinel.txt"), "keep\n", "utf8");
    await assert.rejects(assertSafeOutputDir({ ...options, targetDir: unrelated }));
    await assert.rejects(prepareOutputDir({ ...options, targetDir: unrelated }));
    assert.equal(await readFile(path.join(unrelated, "sentinel.txt"), "utf8"), "keep\n");
    const filePath = path.join(dir, "file.txt");
    await writeFile(filePath, "file\n", "utf8");
    await assert.rejects(assertSafeOutputDir({ ...options, targetDir: filePath }));
    await assert.rejects(prepareOutputDir({ ...options, targetDir: filePath }));
    assert.equal(await readFile(filePath, "utf8"), "file\n");
    const safeDefault = await assertSafeOutputDir({
      ...options,
      targetDir: path.join(ROOT, "release"),
    });
    assert.equal(safeDefault.isDefault, true);
    assert.deepEqual(await snapshotTree(path.join(ROOT, "dist")), distBefore);
    assert.deepEqual(await snapshotTree(path.join(ROOT, "release")), releaseBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("output guard allows the default output, fresh output, empty directories, and marked staging", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-guard-ok-"));
  try {
    const repoRoot = path.join(dir, "repo");
    await mkdir(repoRoot);
    const defaultDir = path.join(repoRoot, "release");
    const defaultOptions = {
      rootDir: repoRoot,
      defaultDir,
      label: "release output directory",
    };
    await prepareOutputDir({ ...defaultOptions, targetDir: defaultDir });
    assert.deepEqual(await readdir(defaultDir), []);
    await writeFile(path.join(defaultDir, "old.txt"), "old\n", "utf8");
    await prepareOutputDir({ ...defaultOptions, targetDir: defaultDir });
    assert.deepEqual(await readdir(defaultDir), []);

    const fresh = path.join(dir, "fresh-release");
    const freshInfo = await prepareOutputDir({ ...defaultOptions, targetDir: fresh });
    assert.equal(freshInfo.exists, false);
    assert.equal(freshInfo.isDefault, false);
    assert.equal(await readFile(path.join(fresh, STAGING_MARKER_NAME), "utf8"), "tavola staging directory\n");
    await writeFile(path.join(fresh, "output.txt"), "output\n", "utf8");
    const reusedInfo = await prepareOutputDir({ ...defaultOptions, targetDir: fresh });
    assert.equal(reusedInfo.marked, true);
    assert.deepEqual(await readdir(fresh), [STAGING_MARKER_NAME]);

    const empty = path.join(dir, "empty-release");
    await mkdir(empty);
    await prepareOutputDir({ ...defaultOptions, targetDir: empty });
    assert.deepEqual(await readdir(empty), [STAGING_MARKER_NAME]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("build and release prepare refuse an unrelated non-empty output directory without changes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-guard-cli-"));
  try {
    const { mirrorPath } = await writeMirrorFixture(dir);
    const target = path.join(dir, "unrelated");
    await mkdir(target, { recursive: true });
    const sentinel = path.join(target, "sentinel.txt");
    await writeFile(sentinel, "keep\n", "utf8");
    const runExpectingRefusal = (file, args) => {
      try {
        execFileSync(process.execPath, [file, ...args], {
          cwd: ROOT,
          env: cleanReleaseEnv(),
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (error) {
        return `${error.stdout ?? ""}${error.stderr ?? ""}`;
      }
      assert.fail(`${file} must refuse the output directory`);
    };
    const buildOutput = runExpectingRefusal("scripts/build.mjs", ["--out", target]);
    assert.match(buildOutput, /Refusing to use the build output directory/u);
    assert.equal(await readFile(sentinel, "utf8"), "keep\n");
    const releaseOutput = runExpectingRefusal("scripts/release-prepare.mjs", [
      "--tag",
      "v0.3.0-beta.12",
      "--mirror",
      mirrorPath,
      "--owner",
      "jambrink",
      "--repo",
      "marinara-tavola",
      "--branch",
      "catalog",
      "--out",
      target,
    ]);
    assert.match(releaseOutput, /Refusing to use the release output directory/u);
    assert.equal(await readFile(sentinel, "utf8"), "keep\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("platform build directories stay in the platform work directory", () => {
  const workDir = path.join(os.tmpdir(), "tavola-platform-work-sample");
  const buildDir = platformBuildDir(workDir, "current");
  assert.equal(buildDir, path.join(path.resolve(workDir), "platform-builds", "current"));
  const relativeToRoot = path.relative(ROOT, buildDir);
  assert.ok(
    relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot),
    "platform build must be outside the repository",
  );
  assert.throws(() => platformBuildDir(workDir, "../escape"));
  assert.throws(() => platformBuildDir(workDir, "Upper"));
  assert.throws(() => platformBuildDir(workDir, ""));
});

test("mirror keeps official entries unchanged and replaces only tavola", () => {
  const otherManifest = { ...fakeManifest("other-pkg", "2.3.4"), legacyDataFolders: ["legacy-data"] };
  const mirror = validateMirrorDocument({
    schemaVersion: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    packages: [
      {
        manifest: otherManifest,
        category: "misc",
        artifact: {
          url: "https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/artifacts/other-pkg-2.3.4.zip",
          sha256: "e".repeat(64),
          bytes: 12345,
        },
      },
      {
        manifest: fakeManifest("tavola", "0.0.1"),
        category: "misc",
        artifact: {
          url: "https://old.example/tavola-0.0.1.zip",
          sha256: "f".repeat(64),
          bytes: 99,
        },
      },
    ],
  });
  const originalOther = JSON.stringify(mirror.packages[0]);
  const mirrorBefore = JSON.stringify(mirror);
  const manifest = fakeManifest("tavola", "0.1.0");
  const archive = Buffer.from("new zip bytes");
  const built = buildCatalog({
    meta: manifestMeta,
    manifest,
    archiveBytes: archive.length,
    archiveSha256: sha256(archive),
    baseUrl: "https://example.com/tavola",
    mirrorCatalog: mirror,
  });
  assert.equal(built.packages.length, 2);
  assert.equal(JSON.stringify(built.packages[0]), originalOther);
  assert.equal(built.packages[0].artifact.sha256, "e".repeat(64));
  assert.equal(built.packages[0].artifact.bytes, 12345);
  assert.equal(built.packages[1].manifest.id, "tavola");
  assert.equal(built.packages[1].manifest.version, "0.1.0");
  assert.equal(built.packages[1].artifact.sha256, sha256(archive));
  assert.equal(mirrorPreservesEntries(mirror, built, manifestMeta), true);
  assert.equal(JSON.stringify(mirror), mirrorBefore, "input mirror must not be mutated");
  assert.equal(mirror.packages[1].manifest.version, "0.0.1");
  assert.equal(mirror.packages[1].artifact.url, "https://old.example/tavola-0.0.1.zip");
  assert.equal(
    built.packages.some((entry) => entry.artifact.url === "https://old.example/tavola-0.0.1.zip"),
    false,
    "old Tavola entry must be absent from the built catalog",
  );
  assert.deepEqual(validateCatalogShape(built, { strictPackageId: manifestMeta.id }), []);
  const brokenOwn = structuredClone(built);
  brokenOwn.packages[1].manifest.unexpected = true;
  assert.ok(
    validateCatalogShape(brokenOwn, { strictPackageId: manifestMeta.id }).some((message) =>
      message.includes("unknown key"),
    ),
  );
});

test("build writes a hash-complete package, deterministic zip and valid catalog", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-build-"));
  try {
    const buildDir = path.join(dir, "dist");
    const build = () =>
      execFileSync(process.execPath, ["scripts/build.mjs", "--out", buildDir], {
        cwd: ROOT,
        env: cleanReleaseEnv(),
        encoding: "utf8",
      });
    build();
    const firstManifest = await readFile(path.join(buildDir, "package", "manifest.json"));
    const firstZip = await readFile(path.join(buildDir, "tavola-0.3.0-beta.12.zip"));
    const firstCatalog = await readFile(path.join(buildDir, "catalog.json"));
    build();
    const secondManifest = await readFile(path.join(buildDir, "package", "manifest.json"));
    const secondZip = await readFile(path.join(buildDir, "tavola-0.3.0-beta.12.zip"));
    const secondCatalog = await readFile(path.join(buildDir, "catalog.json"));
    assert.deepEqual(firstManifest, secondManifest);
    assert.deepEqual(firstZip, secondZip);
    assert.deepEqual(firstCatalog, secondCatalog);

    const manifest = JSON.parse(firstManifest.toString("utf8"));
    const catalog = JSON.parse(firstCatalog.toString("utf8"));
    assert.deepEqual(validateManifestShape(manifest), []);
    assert.deepEqual(validateCatalogShape(catalog), []);
    assert.equal(manifest.version, manifestMeta.version);
    assert.equal(manifest.capabilityApi.major, 1);
    assert.equal(manifest.capabilityApi.minor, CAPABILITY_API_MINOR);
    assert.equal(catalog.packages.length, 1);
    assert.equal(catalog.packages[0].manifest.capabilityApi.minor, CAPABILITY_API_MINOR);
    assert.equal(catalog.packages[0].artifact.sha256, sha256(firstZip));
    assert.equal(catalog.packages[0].artifact.bytes, firstZip.length);
    assert.deepEqual(catalog.packages[0].manifest, manifest);

    const packageDir = path.join(buildDir, "package");
    const packageFiles = await readdir(packageDir, {
      recursive: true,
      withFileTypes: true,
    });
    const payload = packageFiles
      .filter((entry) => entry.isFile() && entry.name !== "manifest.json")
      .map((entry) =>
        path.relative(packageDir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
      )
      .sort();
    assert.deepEqual(
      manifest.files.map((file) => file.path),
      payload,
    );
    for (const file of manifest.files) {
      const bytes = await readFile(path.join(packageDir, file.path));
      assert.equal(sha256(bytes), file.sha256);
      assert.equal(bytes.length, file.bytes);
    }
    const zipStats = await stat(path.join(buildDir, "tavola-0.3.0-beta.12.zip"));
    assert.ok(zipStats.size > 0);
    const builtClient = await readFile(path.join(packageDir, "client.js"), "utf8");
    assert.ok(builtClient.includes("__MARINARA_HOST__"));
    assert.ok(!builtClient.includes("react.production"));
    assert.ok(builtClient.includes("Start campaign"));
    assert.ok(!builtClient.includes("Model proof"));
    const builtServer = await readFile(path.join(packageDir, "server.mjs"), "utf8");
    assert.ok(builtServer.includes("export"));
    assert.ok(!builtServer.includes("@marinara-engine/"));
    // The bundled fflate runtime ships with its MIT notice inside the package.
    const notices = await readFile(path.join(packageDir, "THIRD_PARTY_NOTICES.md"), "utf8");
    assert.ok(notices.includes("fflate"), "notices name fflate");
    assert.ok(notices.includes("MIT License"), "notices carry the MIT license text");
    assert.ok(notices.includes("Copyright (c) 2023 Arjun Barrett"), "notices carry the copyright");
    assert.ok(
      builtServer.includes("fflate") || builtServer.includes("invalid block type"),
      "server bundle includes the fflate ZIP runtime",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shared script helpers keep argument, walk, hash, and secret scan contracts", async () => {
  const buildSpec = {
    valueFlags: [
      ["--base-url", "baseUrl"],
      ["--out", "out"],
    ],
    booleanFlags: [["--catalog-only", "catalogOnly"]],
    defaults: { catalogOnly: false, baseUrl: undefined, out: undefined },
    allowEquals: true,
  };
  assert.deepEqual(
    parseArgs(["--catalog-only", "--base-url=https://example.com/tavola", "--out", "build"], buildSpec),
    { catalogOnly: true, baseUrl: "https://example.com/tavola", out: "build" },
  );
  assert.throws(() => parseArgs(["--base-url"], buildSpec), {
    message: "--base-url needs a value.",
  });
  assert.throws(() => parseArgs(["--base-url", "--out"], buildSpec), {
    message: "--base-url needs a value.",
  });
  assert.throws(() => parseArgs(["--catalog-only=true"], buildSpec), {
    message: "Unknown argument: --catalog-only=true",
  });
  const plainSpec = { valueFlags: [["--tag", "tag"]] };
  assert.throws(() => parseArgs(["--tag=v1"], plainSpec), {
    message: "Unknown argument: --tag=v1",
  });
  assert.throws(() => parseArgs(["--tag", ""], plainSpec), { message: "--tag needs a value." });
  assert.deepEqual(parseArgs([], plainSpec), {});
  assert.deepEqual(parseReleasePrepareArgs(["--tag", "v0.3.0-beta.12"], { X: "1" }), {
    tag: "v0.3.0-beta.12",
    env: { X: "1" },
  });

  const expectedSha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), expectedSha);
  assert.equal(sha256Hex(Buffer.from("abc")), expectedSha);
  assert.equal(sha256Hex("abc"), sha256("abc"));

  const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  const dir = await mkdtemp(path.join(os.tmpdir(), "tavola-walk-test-"));
  try {
    await mkdir(path.join(dir, "nested", "deep"), { recursive: true });
    await mkdir(path.join(dir, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(dir, "top.json"), '{"value":"top"}', "utf8");
    await writeFile(path.join(dir, "nested", "a.txt"), "plain", "utf8");
    await writeFile(
      path.join(dir, "nested", "deep", "b.txt"),
      'token = "sk-test-shared-walk-secret"',
      "utf8",
    );
    await writeFile(path.join(dir, "node_modules", "pkg", "skip.txt"), "skip", "utf8");
    await writeFile(path.join(dir, "node_modules", "skip-root.txt"), "sk-test-shared-walk-secret", "utf8");

    const sortedWalk = (await walkFiles(dir)).sort(byCodeUnit);
    assert.deepEqual(sortedWalk, [
      "nested/a.txt",
      "nested/deep/b.txt",
      "node_modules/pkg/skip.txt",
      "node_modules/skip-root.txt",
      "top.json",
    ]);
    const prefixed = await walkFiles(dir, {
      skipNames: new Set(["node_modules"]),
      prefix: "root",
    });
    assert.deepEqual(prefixed.sort(byCodeUnit), [
      "root/nested/a.txt",
      "root/nested/deep/b.txt",
      "root/top.json",
    ]);
    await assert.rejects(walkFiles(path.join(dir, "missing")), (error) => error?.code === "ENOENT");

    const scan = await scanForSecrets({
      roots: [{ label: "fixture", dir, skipNames: new Set(["node_modules"]), scanAllText: true }],
      secrets: [{ label: "test_key", value: "sk-test-shared-walk-secret" }],
    });
    assert.equal(scan.passed, false);
    assert.equal(scan.scannedFiles, 3);
    assert.deepEqual(scan.failures, [
      {
        root: "fixture",
        file: "nested/deep/b.txt",
        secret: "test_key",
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
