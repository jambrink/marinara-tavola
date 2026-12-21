import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  buildCatalog,
  DEFAULT_CATALOG_BASE_URL,
  normalizeCatalogBaseUrl,
  validateMirrorDocument,
} from "./lib/catalog.mjs";
import { prepareOutputDir } from "./lib/output-guard.mjs";
import { validateCatalogShape, validateManifestShape } from "./lib/schema.mjs";
import { createDeterministicZip } from "./lib/zip.mjs";
import { manifestMeta } from "../src/manifest-meta.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HOST_SHIMS = {
  react: `const host = globalThis.__MARINARA_HOST__;
const mod = host && host.version === 1 && host.modules ? host.modules.react : null;
if (!mod) throw new Error("Marinara Engine does not provide the react host module.");
export default mod.default ?? mod;
export const createElement = mod.createElement;
export const useState = mod.useState;
export const useEffect = mod.useEffect;
export const useCallback = mod.useCallback;
export const useMemo = mod.useMemo;
export const useRef = mod.useRef;
export const Fragment = mod.Fragment;
`,
  "react/jsx-runtime": `const host = globalThis.__MARINARA_HOST__;
const mod = host && host.version === 1 && host.modules ? host.modules["react/jsx-runtime"] : null;
if (!mod) throw new Error("Marinara Engine does not provide the react/jsx-runtime host module.");
export default mod;
export const jsx = mod.jsx;
export const jsxs = mod.jsxs;
export const Fragment = mod.Fragment;
`,
  "react-dom/client": `const host = globalThis.__MARINARA_HOST__;
const mod = host && host.version === 1 && host.modules ? host.modules["react-dom/client"] : null;
if (!mod) throw new Error("Marinara Engine does not provide the react-dom/client host module.");
export default mod;
export const createRoot = mod.createRoot;
export const hydrateRoot = mod.hydrateRoot;
`,
};

function hostModuleShimPlugin() {
  return {
    name: "marinara-host-module-shims",
    setup(build) {
      build.onResolve({ filter: /^(?:react|react\/jsx-runtime|react-dom\/client)$/ }, (args) => ({
        path: args.path,
        namespace: "marinara-host-shim",
      }));
      build.onLoad({ filter: /.*/, namespace: "marinara-host-shim" }, (args) => {
        const contents = HOST_SHIMS[args.path];
        if (!contents) throw new Error(`No host shim for ${args.path}`);
        return { contents, loader: "js" };
      });
    },
  };
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function walkFiles(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

function sortPaths(paths) {
  return [...paths].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

async function bundleServer(packageDir) {
  await build({
    absWorkingDir: ROOT,
    entryPoints: ["src/server/index.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: path.join(packageDir, "server.mjs"),
    legalComments: "none",
    minify: false,
    sourcemap: false,
    treeShaking: true,
  });
}

async function bundleClient(packageDir) {
  await build({
    absWorkingDir: ROOT,
    entryPoints: ["src/client/index.tsx"],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "react",
    outfile: path.join(packageDir, "client.js"),
    plugins: [hostModuleShimPlugin()],
    legalComments: "none",
    minify: false,
    sourcemap: false,
    treeShaking: true,
  });
}

async function preparePackageFiles(distDir) {
  const packageDir = path.join(distDir, "package");
  await prepareOutputDir({
    targetDir: distDir,
    rootDir: ROOT,
    defaultDir: path.join(ROOT, "dist"),
    label: "build output directory",
  });
  await mkdir(packageDir, { recursive: true });
  await copyFile(path.join(ROOT, "src", "agents.json"), path.join(packageDir, "agents.json"));
  const assetSource = path.join(ROOT, "assets");
  let assetFiles = [];
  try {
    assetFiles = await walkFiles(assetSource);
  } catch {
    throw new Error("The assets directory is missing. Run npm run icons.");
  }
  for (const relative of sortPaths(assetFiles)) {
    const target = path.join(packageDir, "assets", relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(assetSource, relative), target);
  }
  await bundleServer(packageDir);
  await bundleClient(packageDir);
}

async function collectPayloadFiles(packageDir) {
  const relativePaths = sortPaths((await walkFiles(packageDir)).filter((entry) => entry !== "manifest.json"));
  const files = [];
  for (const relative of relativePaths) {
    const bytes = await readFile(path.join(packageDir, relative));
    files.push({ path: relative, sha256: sha256Hex(bytes), bytes: bytes.length });
  }
  return files;
}

function buildManifest(files) {
  const { catalogGeneratedAt: _catalogGeneratedAt, ...base } = manifestMeta;
  return { ...base, files };
}

async function writeJson(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function loadMirror(source) {
  if (!source) return undefined;
  if (/^http:\/\//iu.test(source)) {
    throw new Error("The mirror catalog URL must use https://.");
  }
  let raw;
  if (/^https:\/\//iu.test(source)) {
    const response = await fetch(source, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Mirror catalog request failed with HTTP ${response.status}`);
    raw = await response.text();
  } else {
    raw = await readFile(path.resolve(ROOT, source), "utf8");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("The mirror catalog is not valid JSON.");
  }
  return validateMirrorDocument(parsed);
}

function parseArgs(argv) {
  const options = {
    catalogOnly: false,
    baseUrl: undefined,
    catalogUrl: undefined,
    mirror: undefined,
    out: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--catalog-only") {
      options.catalogOnly = true;
    } else if (arg === "--base-url" || arg === "--catalog-url" || arg === "--mirror" || arg === "--out") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
      if (arg === "--base-url") options.baseUrl = value;
      else if (arg === "--catalog-url") options.catalogUrl = value;
      else if (arg === "--mirror") options.mirror = value;
      else options.out = value;
      index += 1;
    } else if (arg.startsWith("--base-url=")) {
      options.baseUrl = arg.slice("--base-url=".length);
    } else if (arg.startsWith("--catalog-url=")) {
      options.catalogUrl = arg.slice("--catalog-url=".length);
    } else if (arg.startsWith("--mirror=")) {
      options.mirror = arg.slice("--mirror=".length);
    } else if (arg.startsWith("--out=")) {
      options.out = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function resolveOutDir(options) {
  const selected = options.out ?? process.env.TAVOLA_BUILD_OUT ?? "dist";
  if (typeof selected !== "string" || selected.trim().length === 0) {
    throw new Error("The build output directory must not be empty.");
  }
  return path.resolve(ROOT, selected);
}

async function writeCatalog(
  distDir,
  { meta, manifest, archiveBytes, archiveSha256, baseUrl, catalogUrl, mirrorSource },
) {
  const mirrorCatalog = mirrorSource ? await loadMirror(mirrorSource) : undefined;
  const catalog = buildCatalog({
    meta,
    manifest,
    archiveBytes: archiveBytes.length,
    archiveSha256,
    baseUrl,
    catalogUrl,
    mirrorCatalog,
  });
  const errors = validateCatalogShape(catalog, { strictPackageId: manifest.id });
  if (errors.length > 0) throw new Error(`Catalog validation failed:\n${errors.join("\n")}`);
  await writeJson(path.join(distDir, "catalog.json"), catalog);
  return catalog;
}

async function buildAll(options) {
  const packageJson = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  if (packageJson.version !== manifestMeta.version) {
    throw new Error("package.json version and src/manifest-meta.mjs version must match.");
  }
  const distDir = resolveOutDir(options);
  const packageDir = path.join(distDir, "package");
  const baseUrl = normalizeCatalogBaseUrl(
    options.baseUrl ?? process.env.TAVOLA_CATALOG_BASE_URL ?? DEFAULT_CATALOG_BASE_URL,
  );
  const mirrorSource = options.mirror ?? process.env.TAVOLA_CATALOG_MIRROR;
  await preparePackageFiles(distDir);
  const files = await collectPayloadFiles(packageDir);
  const manifest = buildManifest(files);
  const manifestErrors = validateManifestShape(manifest);
  if (manifestErrors.length > 0) throw new Error(`Manifest validation failed:\n${manifestErrors.join("\n")}`);
  await writeJson(path.join(packageDir, "manifest.json"), manifest);

  const manifestBytes = await readFile(path.join(packageDir, "manifest.json"));
  const entries = [{ path: "manifest.json", data: manifestBytes }];
  for (const file of files) {
    entries.push({ path: file.path, data: await readFile(path.join(packageDir, file.path)) });
  }
  const archive = createDeterministicZip(entries);
  const archiveName = `${manifest.id}-${manifest.version}.zip`;
  await writeFile(path.join(distDir, archiveName), archive);
  const archiveSha = sha256Hex(archive);
  const catalog = await writeCatalog(distDir, {
    meta: manifestMeta,
    manifest,
    archiveBytes: archive,
    archiveSha256: archiveSha,
    baseUrl,
    catalogUrl: options.catalogUrl,
    mirrorSource,
  });
  const tavola = catalog.packages.find((entry) => entry.manifest.id === manifest.id);
  console.log(`Built ${manifest.id} ${manifest.version}`);
  console.log(`Archive ${archiveName} sha256=${archiveSha} bytes=${archive.length}`);
  console.log(
    `Catalog generatedAt=${catalog.generatedAt} packages=${catalog.packages.length} artifact=${tavola?.artifact.url ?? ""}`,
  );
}

async function rebuildCatalogOnly(options) {
  const distDir = resolveOutDir(options);
  const packageDir = path.join(distDir, "package");
  const manifest = JSON.parse(await readFile(path.join(packageDir, "manifest.json"), "utf8"));
  const archivePath = path.join(distDir, `${manifest.id}-${manifest.version}.zip`);
  const archive = await readFile(archivePath);
  const archiveSha = sha256Hex(archive);
  const baseUrl = normalizeCatalogBaseUrl(
    options.baseUrl ?? process.env.TAVOLA_CATALOG_BASE_URL ?? DEFAULT_CATALOG_BASE_URL,
  );
  const mirrorSource = options.mirror ?? process.env.TAVOLA_CATALOG_MIRROR;
  const catalog = await writeCatalog(distDir, {
    meta: manifestMeta,
    manifest,
    archiveBytes: archive,
    archiveSha256: archiveSha,
    baseUrl,
    catalogUrl: options.catalogUrl,
    mirrorSource,
  });
  console.log(`Wrote catalog.json with ${catalog.packages.length} packages.`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.catalogOnly) await rebuildCatalogOnly(options);
    else await buildAll(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
