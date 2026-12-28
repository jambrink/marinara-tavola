import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const TOOL_DIRS = ["scripts", "tests"];

const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gu,
  /\bexport\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/gu,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/gu,
];

const AREA_RULES = {
  core: {
    allowedAreas: ["core"],
    allowedBare: [],
    allowNode: false,
  },
  server: {
    allowedAreas: ["server", "core"],
    // fflate (MIT) is the only runtime dependency: ZIP backup export/import.
    allowedBare: ["fflate"],
    allowNode: true,
  },
  client: {
    allowedAreas: ["client", "core"],
    allowedBare: ["react", "react-dom/client", "react/jsx-runtime"],
    allowNode: false,
  },
};

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (entry.isFile() && /\.(?:ts|tsx|mjs|js)$/u.test(entry.name)) files.push(full);
  }
  return files;
}

function areaOf(relative) {
  const parts = relative.split(/[\\/]/u);
  return parts[0];
}

function isEngineSourceImport(specifier) {
  if (specifier.startsWith("@marinara-engine/")) return true;
  return /(?:^|[\\/])packages[\\/](?:server|client|shared)(?:[\\/]|$)/u.test(specifier);
}

function specifiersIn(source) {
  const found = [];
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) found.push(match[1]);
  }
  return found;
}

const SAVE_VERSION_PATH = "core/save-version.ts";
const VERSION_LITERAL_PATTERNS = [
  /\b(?:CAMPAIGN_SCHEMA_VERSION|CAMPAIGN_RULES_VERSION|PROGRESS_SCHEMA_VERSION|TURN_SCHEMA_VERSION|WORLD_SCHEMA_VERSION|RULES_VERSION|CHECK_RULES_VERSION|BACKUP_FORMAT_VERSION)\s*=\s*[1-9]\d*/u,
  /\bBACKUP_FORMAT_VERSIONS\s*=\s*\[\s*[1-9]\d*/u,
  /\b(?:schemaVersion|rulesVersion|formatVersion)\s*(?::|===|!==|==|!=)\s*[1-9]\d*/u,
];

const failures = [];
const files = await walk(SRC);
for (const file of files) {
  const relative = path.relative(ROOT, file).split(path.sep).join("/");
  const sourceRelative = path.relative(SRC, file).split(path.sep).join("/");
  const area = areaOf(sourceRelative);
  if (area === "manifest-meta.mjs") continue;
  const rules = AREA_RULES[area];
  if (!rules) {
    failures.push(`${relative}: file is outside src/core, src/server and src/client`);
    continue;
  }
  const source = await readFile(file, "utf8");
  for (const specifier of specifiersIn(source)) {
    if (isEngineSourceImport(specifier)) {
      failures.push(`${relative}: imports Engine source "${specifier}"`);
      continue;
    }
    if (specifier.startsWith("node:")) {
      if (!rules.allowNode) failures.push(`${relative}: ${area} must not import "${specifier}"`);
      continue;
    }
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      const resolved = path.resolve(path.dirname(file), specifier);
      const relativeToRoot = path.relative(ROOT, resolved).split(path.sep).join("/");
      if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
        failures.push(`${relative}: import "${specifier}" escapes the repository`);
        continue;
      }
      const relativeToSrc = path.relative(SRC, resolved).split(path.sep).join("/");
      if (relativeToSrc.startsWith("..") || path.isAbsolute(relativeToSrc)) {
        failures.push(`${relative}: import "${specifier}" leaves src`);
        continue;
      }
      const targetArea = areaOf(relativeToSrc);
      if (!rules.allowedAreas.includes(targetArea)) {
        failures.push(`${relative}: ${area} must not import ${targetArea} source ("${specifier}")`);
      }
      continue;
    }
    if (!rules.allowedBare.includes(specifier)) {
      failures.push(`${relative}: unexpected external import "${specifier}"`);
    }
  }
  if (area === "core" && /\b(?:fetch|XMLHttpRequest)\s*\(/u.test(source)) {
    failures.push(`${relative}: core must not perform I/O`);
  }
  if (sourceRelative !== SAVE_VERSION_PATH) {
    for (const pattern of VERSION_LITERAL_PATTERNS) {
      if (pattern.test(source)) {
        failures.push(`${relative}: stored version literal must come from SAVE_VERSION`);
        break;
      }
    }
  }
}

const toolFiles = [];
for (const directory of TOOL_DIRS) {
  toolFiles.push(...(await walk(path.join(ROOT, directory))));
}
for (const file of toolFiles) {
  const relative = path.relative(ROOT, file).split(path.sep).join("/");
  const source = await readFile(file, "utf8");
  for (const specifier of specifiersIn(source)) {
    if (isEngineSourceImport(specifier)) {
      failures.push(`${relative}: imports Engine source "${specifier}"`);
    }
  }
}

if (failures.length > 0) {
  console.error("Boundary check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(
  `Boundary check passed for ${files.length} source files and ${toolFiles.length} script and test files.`,
);
