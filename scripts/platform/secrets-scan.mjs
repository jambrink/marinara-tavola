import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { escapeRegExp } from "./support.mjs";

const TEXT_EXTENSIONS = new Set([
  ".json",
  ".md",
  ".txt",
  ".mjs",
  ".cjs",
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".yml",
  ".yaml",
  ".html",
  ".css",
  ".env",
]);

const MAX_SCAN_BYTES = 5 * 1024 * 1024;

async function walkFiles(directory, skipNames, relative = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(full, skipNames, childRelative)));
    else if (entry.isFile()) files.push({ full, relative: childRelative });
  }
  return files;
}

function jsonContainsStringValue(value, target) {
  if (typeof value === "string") return value === target;
  if (Array.isArray(value)) return value.some((entry) => jsonContainsStringValue(entry, target));
  if (value && typeof value === "object") {
    return Object.values(value).some((entry) => jsonContainsStringValue(entry, target));
  }
  return false;
}

function contextualMatch(text, secret) {
  const escaped = escapeRegExp(secret);
  const pattern = new RegExp(
    `(?:api[_-]?key|authorization|password|passwd|secret|token|x-api-key|x-admin-secret)["']?\\s*[:=]\\s*["']?(?:bearer\\s+)?${escaped}(?![A-Za-z0-9_-])`,
    "iu",
  );
  if (pattern.test(text)) return "auth-field";
  const bearer = new RegExp(`\\bBearer\\s+${escaped}(?![A-Za-z0-9_-])`, "iu");
  if (bearer.test(text)) return "bearer";
  return null;
}

export async function scanForSecrets({ roots, secrets }) {
  const failures = [];
  let scannedFiles = 0;
  const method = {
    longSecrets: "raw byte search across every scanned file",
    allSecrets: "auth-field and Bearer context patterns on text files plus JSON exact string value equality",
    shortGenericKeys: "keys shorter than 8 characters are not matched as bare prose tokens",
  };
  for (const root of roots) {
    const files = await walkFiles(root.dir, root.skipNames ?? new Set());
    for (const file of files) {
      let buffer;
      try {
        buffer = await readFile(file.full);
      } catch {
        continue;
      }
      if (buffer.length > MAX_SCAN_BYTES) continue;
      scannedFiles += 1;
      const text = buffer.includes(0) ? null : buffer.toString("utf8");
      const lowerPath = file.relative.toLowerCase();
      const extension = path.extname(lowerPath);
      let parsedJson = null;
      if (extension === ".json" && text !== null) {
        try {
          parsedJson = JSON.parse(text);
        } catch {
          parsedJson = null;
        }
      }
      for (const secret of secrets) {
        if (!secret.value) continue;
        const value = secret.value;
        let matched = false;
        if (value.length >= 8) {
          matched = buffer.includes(Buffer.from(value, "utf8"));
        }
        if (!matched && text !== null && (TEXT_EXTENSIONS.has(extension) || root.scanAllText)) {
          matched = contextualMatch(text, value) !== null;
        }
        if (!matched && parsedJson !== null && jsonContainsStringValue(parsedJson, value)) {
          matched = true;
        }
        if (matched) {
          failures.push({
            root: root.label,
            file: file.relative,
            secret: secret.label,
          });
        }
      }
    }
  }
  return { passed: failures.length === 0, scannedFiles, failures, method };
}
